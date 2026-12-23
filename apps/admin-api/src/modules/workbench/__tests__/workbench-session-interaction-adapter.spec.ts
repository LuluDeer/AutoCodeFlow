/**
 * 工作台审批端口的**真实副作用**单测（内存替身，无 PG / Redis / Nest）。
 *
 * 覆盖：
 * ① deny / withdraw 结算 tool_calls 台账 + 发 tool_call_status_changed（settled）；
 * ② approval_decided 事件带 decision=deny/withdraw（与 status=denied 并存）；
 * ③ 建单人 grant 自己 ⇒ AGENT_APPROVAL_SELF_DENIED + 零副作用；
 * ④ 已处置 / 不存在 / 不匹配 ⇒ false + 零副作用；
 * ⑤ requestAbort 只认 result.aborted（终态 false，不假成功）。
 * ⑥ 处置附言：仅非空 note 写一条 workbench.approval_decided 审计（detail 最小四字段）；
 * ⑦ deny/withdraw 的员工评估 best-effort 回填，抛错/缺席不阻断主流程。
 */
import { Logger } from "@nestjs/common";
import type { ModuleRef } from "@nestjs/core";
import { getQueueToken } from "@nestjs/bullmq";
import { DataSource } from "typeorm";

import { AuditService } from "../../audit/audit.service";
import { EmployeeEvaluationService } from "../../employee/evaluation/employee-evaluation.service";
import { AgentApprovalsService } from "../../agent/runtime/agent-approvals.service";
import { AgentEventStreamService } from "../../agent/runtime/agent-event-stream.service";
import { AgentSessionService } from "../../agent/runtime/agent-session.service";
import { AGENT_QUEUE_NAME } from "../../agent/runtime/agent.processor";
import { createWorkbenchSessionInteractionPort } from "../workbench-session-interaction.adapter";
import type { WorkbenchDecideApprovalInput } from "../workbench-session-interaction.port";

type Any = Record<string, any>;

const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const KEY = "apr-22222222-2222-4222-8222-222222222222-abcdef0123456789";

function harness(
  options: {
    approvalStatus?: string;
    sessionCreatedBy?: string;
    abortResult?: Any;
    evaluatorThrows?: boolean;
    evaluatorResolveThrows?: boolean;
    auditThrows?: boolean;
    sessionStatus?: string;
    sessionMissing?: boolean;
    decideError?: unknown;
  } = {},
) {
  const approval: Any = {
    approvalKey: KEY,
    sessionId: SESSION_ID,
    toolName: "update_task",
    status: options.approvalStatus ?? "pending",
  };
  const session: Any = {
    id: SESSION_ID,
    status: options.sessionStatus ?? "waiting_input",
    totalSteps: 3,
    createdBy: options.sessionCreatedBy ?? "user:99",
  };
  const toolCalls: Any[] = [
    {
      approvalId: KEY,
      status: "awaiting_approval",
      toolCallId: "tc-1",
      toolName: "update_task",
      tier: "write",
      durationMs: 12,
      resultJson: null,
      errorMessage: null,
      resultTruncated: false,
    },
  ];

  const approvals = {
    findByKey: jest.fn(async () => approval),
    decide: jest.fn(async (_key: string, status: string) => {
      if (options.decideError !== undefined) throw options.decideError;
      return { ...approval, status };
    }),
    hasPendingForSession: jest.fn(async () => false),
  };
  const sessions = {
    findById: jest.fn(async () => (options.sessionMissing ? null : session)),
    // 真实语义：条件写 awaiting_approval → denied，返回受影响行数
    settleToolCallByApprovalId: jest.fn(async () => {
      let affected = 0;
      for (const row of toolCalls) {
        if (row.approvalId === KEY && row.status === "awaiting_approval") {
          row.status = "denied";
          row.errorMessage = `已被 ... 人工拒绝（审批单 ${KEY}）——不得重试同一调用`;
          affected += 1;
        }
      }
      return affected;
    }),
    listToolCalls: jest.fn(async () => toolCalls),
    findEventSeqByRef: jest.fn(async () => 7),
    tryAppendEvent: jest.fn(async () => 1),
  };
  const stream = {
    requestAbort: jest.fn(
      async () =>
        options.abortResult ?? {
          sessionId: SESSION_ID,
          status: "aborted",
          aborted: true,
        },
    ),
    sendMessageAndResume: jest.fn(),
  };
  const queue = { add: jest.fn(async () => ({})) };
  const audit = {
    log: jest.fn(async (_payload: unknown) => {
      if (options.auditThrows) throw new Error("audit unavailable");
    }),
  };
  const evaluator = {
    backfillByApprovalKey: jest.fn(async () => {
      if (options.evaluatorThrows) throw new Error("backfill failed");
      return 1;
    }),
  };
  const moduleRef = {
    get: jest.fn((token: unknown) => {
      // constant-time-exempt: Nest DI token 判别（mock moduleRef.get），非凭据比较
      if (token === AgentSessionService) return sessions;
      // constant-time-exempt: Nest DI token 判别（mock moduleRef.get），非凭据比较
      if (token === AgentApprovalsService) return approvals;
      if (token === AgentEventStreamService) return stream;
      if (token === getQueueToken(AGENT_QUEUE_NAME)) return queue;
      if (token === DataSource) return { query: jest.fn() };
      if (token === AuditService) return audit;
      if (token === EmployeeEvaluationService) {
        if (options.evaluatorResolveThrows) {
          throw new Error("EmployeeEvaluationService unavailable");
        }
        return evaluator;
      }
      return {};
    }),
  } as unknown as ModuleRef;

  const port = createWorkbenchSessionInteractionPort(moduleRef);
  return {
    port,
    approvals,
    sessions,
    stream,
    queue,
    toolCalls,
    approval,
    session,
    audit,
    evaluator,
  };
}

function decideInput(
  decision: WorkbenchDecideApprovalInput["decision"],
): WorkbenchDecideApprovalInput {
  return {
    sessionId: SESSION_ID,
    approvalKey: KEY,
    decision,
    actor: "user:42",
    username: "alice",
  };
}

describe("工作台审批 — deny/withdraw 真实副作用", () => {
  it.each(["deny", "withdraw"] as const)(
    "%s：结算台账 + tool_call_status_changed + decision 字段",
    async (decision) => {
      const h = harness();
      await expect(h.port.decideApproval(decideInput(decision))).resolves.toBe(
        true,
      );

      // ① 审批流转：denied + 显式 decision（withdraw 与 deny 同 status 不同 decision）
      expect(h.approvals.decide).toHaveBeenCalledTimes(1);
      expect(h.approvals.decide).toHaveBeenCalledWith(
        KEY,
        "denied",
        decision === "withdraw" ? "withdraw:user:42" : "alice",
        decision,
      );

      // ② tool_calls 台账真的从 awaiting_approval 翻到 denied
      expect(h.sessions.settleToolCallByApprovalId).toHaveBeenCalledTimes(1);
      expect(h.sessions.settleToolCallByApprovalId).toHaveBeenCalledWith(
        KEY,
        "denied",
        expect.stringContaining(KEY),
      );
      expect(h.toolCalls[0].status).toBe("denied");

      // ③ settled 事件真的发出（且只发一次，causedBySeq 指向 approval_decided）
      expect(h.sessions.tryAppendEvent).toHaveBeenCalledTimes(1);
      expect(h.sessions.findEventSeqByRef).toHaveBeenCalledWith(
        SESSION_ID,
        "approval_decided",
        { approvalKey: KEY, status: "denied" },
      );
      const event = (
        h.sessions.tryAppendEvent.mock.calls[0] as Any[]
      )[1] as Any;
      expect(event.kind).toBe("tool_call_status_changed");
      expect(event.causedBySeq).toBe(7);
      expect(event.payload).toMatchObject({
        toolCallId: "tc-1",
        status: "denied",
      });

      // ④ 恢复入队仍然发生（与既有契约一致）
      expect(h.queue.add).toHaveBeenCalledTimes(1);
    },
  );

  it("grant：不结算台账、不发 settled，decision=grant；scope 缺省=派生(true)", async () => {
    const h = harness();
    await expect(h.port.decideApproval(decideInput("grant"))).resolves.toBe(
      true,
    );
    expect(h.approvals.decide).toHaveBeenCalledWith(
      KEY,
      "granted",
      "alice",
      "grant",
      { deriveSessionGrant: true },
    );
    expect(h.sessions.settleToolCallByApprovalId).not.toHaveBeenCalled();
    expect(h.sessions.tryAppendEvent).not.toHaveBeenCalled();
  });

  it("grant scope=once：第 5 参 deriveSessionGrant=false（不派生）", async () => {
    const h = harness();
    await expect(
      h.port.decideApproval({ ...decideInput("grant"), scope: "once" }),
    ).resolves.toBe(true);
    expect(h.approvals.decide).toHaveBeenCalledWith(
      KEY,
      "granted",
      "alice",
      "grant",
      { deriveSessionGrant: false },
    );
  });

  it("grant scope=session + 白名单工具：第 5 参 deriveSessionGrant=true", async () => {
    const h = harness();
    h.approval.toolName = "rollback_task_version";
    await expect(
      h.port.decideApproval({ ...decideInput("grant"), scope: "session" }),
    ).resolves.toBe(true);
    expect(h.approvals.decide).toHaveBeenCalledWith(
      KEY,
      "granted",
      "alice",
      "grant",
      { deriveSessionGrant: true },
    );
  });

  it("grant scope=session + 非白名单工具：VALIDATION_FAILED 且零副作用（不静默降级）", async () => {
    const h = harness(); // toolName = update_task（不在白名单）
    let error: unknown;
    try {
      await h.port.decideApproval({
        ...decideInput("grant"),
        scope: "session",
      });
    } catch (err) {
      error = err;
    }
    expect(error).toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(h.approvals.decide).not.toHaveBeenCalled();
    expect(h.sessions.settleToolCallByApprovalId).not.toHaveBeenCalled();
    expect(h.queue.add).not.toHaveBeenCalled();
  });

  it("deny/withdraw 带 scope 也忽略：仍 4 参调用，无第 5 参", async () => {
    for (const decision of ["deny", "withdraw"] as const) {
      const h = harness();
      await expect(
        h.port.decideApproval({ ...decideInput(decision), scope: "session" }),
      ).resolves.toBe(true);
      expect(h.approvals.decide.mock.calls[0]).toHaveLength(4);
    }
  });

  it("建单人 grant 自己 ⇒ AGENT_APPROVAL_SELF_DENIED 且零副作用", async () => {
    const h = harness({ sessionCreatedBy: "user:42" });
    let error: unknown;
    try {
      await h.port.decideApproval(decideInput("grant"));
    } catch (err) {
      error = err;
    }
    expect(error).toMatchObject({
      errorCode: "AGENT_APPROVAL_SELF_DENIED",
    });
    expect(h.approvals.decide).not.toHaveBeenCalled();
    expect(h.sessions.settleToolCallByApprovalId).not.toHaveBeenCalled();
    expect(h.sessions.tryAppendEvent).not.toHaveBeenCalled();
    expect(h.queue.add).not.toHaveBeenCalled();
  });

  it("已处置 / 不存在 / 会话不匹配 ⇒ false，零副作用", async () => {
    const decided = harness({ approvalStatus: "granted" });
    await expect(
      decided.port.decideApproval(decideInput("deny")),
    ).resolves.toBe(false);
    expect(decided.approvals.decide).not.toHaveBeenCalled();
    expect(decided.sessions.settleToolCallByApprovalId).not.toHaveBeenCalled();
    expect(decided.queue.add).not.toHaveBeenCalled();

    const missing = harness();
    missing.approvals.findByKey.mockResolvedValueOnce(null);
    await expect(
      missing.port.decideApproval(decideInput("deny")),
    ).resolves.toBe(false);
    expect(missing.approvals.decide).not.toHaveBeenCalled();

    const mismatch = harness();
    mismatch.approvals.findByKey.mockResolvedValueOnce({
      ...mismatch.approval,
      sessionId: "other",
    });
    await expect(
      mismatch.port.decideApproval(decideInput("deny")),
    ).resolves.toBe(false);
    expect(mismatch.approvals.decide).not.toHaveBeenCalled();
  });
});

describe("工作台审批 — 附言落审计（可回读的最小口径）", () => {
  it.each(["grant", "deny", "withdraw"] as const)(
    "%s：带 note 写一条 workbench.approval_decided 审计，detail 仅四字段且已 trim",
    async (decision) => {
      const h = harness();
      await expect(
        h.port.decideApproval({
          ...decideInput(decision),
          note: "  先复核回滚点  ",
        }),
      ).resolves.toBe(true);
      expect(h.audit.log).toHaveBeenCalledTimes(1);
      expect(h.audit.log).toHaveBeenCalledWith({
        action: "workbench.approval_decided",
        resource: "workbench",
        resourceId: KEY,
        username: "alice",
        detail: {
          approvalKey: KEY,
          sessionId: SESSION_ID,
          decision,
          note: "先复核回滚点",
        },
      });
      const payload = h.audit.log.mock.calls[0][0] as Any;
      expect(Object.keys(payload.detail).sort()).toEqual([
        "approvalKey",
        "decision",
        "note",
        "sessionId",
      ]);
    },
  );

  it("note 缺失：不写审计（审批本身仍成功）", async () => {
    const h = harness();
    await expect(h.port.decideApproval(decideInput("deny"))).resolves.toBe(
      true,
    );
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it("note 纯空白：视同未填，不写审计也不落空 note", async () => {
    const h = harness();
    await expect(
      h.port.decideApproval({ ...decideInput("deny"), note: " \t\n " }),
    ).resolves.toBe(true);
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it("note 超过 500：adapter 兜底截到 500 再落审计", async () => {
    const h = harness();
    await expect(
      h.port.decideApproval({
        ...decideInput("deny"),
        note: `  ${"x".repeat(600)}  `,
      }),
    ).resolves.toBe(true);
    const payload = h.audit.log.mock.calls[0][0] as Any;
    expect(payload.detail.note).toBe("x".repeat(500));
  });

  it("审计写入抛错：只 warn，不阻断审批主流程（仍入队恢复）", async () => {
    const h = harness({ auditThrows: true });
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    try {
      await expect(
        h.port.decideApproval({ ...decideInput("deny"), note: "保留附言" }),
      ).resolves.toBe(true);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("workbench approval note audit skipped"),
      );
    } finally {
      warn.mockRestore();
    }
    expect(h.approvals.decide).toHaveBeenCalledTimes(1);
    expect(h.queue.add).toHaveBeenCalledTimes(1);
  });
});

describe("工作台审批 — deny/withdraw 员工评估回填（best-effort）", () => {
  it.each(["deny", "withdraw"] as const)(
    "%s：调用 backfillByApprovalKey(key, 'rejected')",
    async (decision) => {
      const h = harness();
      await expect(h.port.decideApproval(decideInput(decision))).resolves.toBe(
        true,
      );
      expect(h.evaluator.backfillByApprovalKey).toHaveBeenCalledTimes(1);
      expect(h.evaluator.backfillByApprovalKey).toHaveBeenCalledWith(
        KEY,
        "rejected",
      );
    },
  );

  it("grant：不回填员工评估（backfill 零调用）", async () => {
    const h = harness();
    await expect(h.port.decideApproval(decideInput("grant"))).resolves.toBe(
      true,
    );
    expect(h.evaluator.backfillByApprovalKey).not.toHaveBeenCalled();
  });

  it("回填抛错：只 warn，deny 主流程仍成功（台账/事件/恢复照常）", async () => {
    const h = harness({ evaluatorThrows: true });
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    try {
      await expect(h.port.decideApproval(decideInput("deny"))).resolves.toBe(
        true,
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("employee audit backfill skipped"),
      );
    } finally {
      warn.mockRestore();
    }
    expect(h.evaluator.backfillByApprovalKey).toHaveBeenCalledWith(
      KEY,
      "rejected",
    );
    expect(h.sessions.settleToolCallByApprovalId).toHaveBeenCalledTimes(1);
    expect(h.sessions.tryAppendEvent).toHaveBeenCalledTimes(1);
    expect(h.queue.add).toHaveBeenCalledTimes(1);
  });

  it("EmployeeEvaluationService 解析抛错（未装配）：只 warn，主流程不阻断", async () => {
    const h = harness({ evaluatorResolveThrows: true });
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    try {
      await expect(
        h.port.decideApproval(decideInput("withdraw")),
      ).resolves.toBe(true);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("employee audit backfill skipped"),
      );
    } finally {
      warn.mockRestore();
    }
    expect(h.sessions.settleToolCallByApprovalId).toHaveBeenCalledTimes(1);
    expect(h.queue.add).toHaveBeenCalledTimes(1);
  });

  it("已处置（false）不触发回填", async () => {
    const h = harness({ approvalStatus: "denied" });
    await expect(h.port.decideApproval(decideInput("deny"))).resolves.toBe(
      false,
    );
    expect(h.evaluator.backfillByApprovalKey).not.toHaveBeenCalled();
  });
});

describe("工作台取消 — result.aborted", () => {
  it("终态会话 aborted=false ⇒ 端口返回 false（不是 Boolean(result)）", async () => {
    const h = harness({
      abortResult: {
        sessionId: SESSION_ID,
        status: "succeeded",
        aborted: false,
      },
    });
    await expect(h.port.requestAbort(SESSION_ID, "user:42")).resolves.toBe(
      false,
    );
  });

  it("非终态 aborted=true ⇒ true", async () => {
    const h = harness();
    await expect(h.port.requestAbort(SESSION_ID, "user:42")).resolves.toBe(
      true,
    );
  });
});

describe("工作台审批 — 会话不可执行时零写入、不假成功（R33 P1）", () => {
  it.each([
    "aborted",
    "succeeded",
    "failed",
    "budget_exceeded",
    "running",
    "pending",
  ])(
    "会话 status=%s 时 grant/deny/withdraw 全部返回 false 且零副作用",
    async (status) => {
      for (const decision of ["grant", "deny", "withdraw"] as const) {
        const h = harness({ sessionStatus: status });
        await expect(
          h.port.decideApproval(decideInput(decision)),
        ).resolves.toBe(false);
        // 审批状态、台账、事件、恢复入队、附言审计、员工评估回填：一律未发生
        expect(h.approvals.decide).not.toHaveBeenCalled();
        expect(h.sessions.settleToolCallByApprovalId).not.toHaveBeenCalled();
        expect(h.sessions.tryAppendEvent).not.toHaveBeenCalled();
        expect(h.queue.add).not.toHaveBeenCalled();
        expect(h.audit.log).not.toHaveBeenCalled();
        expect(h.evaluator.backfillByApprovalKey).not.toHaveBeenCalled();
        expect(h.toolCalls[0].status).toBe("awaiting_approval");
      }
    },
  );

  it("会话行缺失：fail-closed false，不写审批", async () => {
    const h = harness({ sessionMissing: true });
    await expect(h.port.decideApproval(decideInput("deny"))).resolves.toBe(
      false,
    );
    expect(h.approvals.decide).not.toHaveBeenCalled();
    expect(h.sessions.settleToolCallByApprovalId).not.toHaveBeenCalled();
    expect(h.queue.add).not.toHaveBeenCalled();
  });

  it("aborted + pending + 带 note：不写审计、不回填、不改变审批与台账", async () => {
    const h = harness({ sessionStatus: "aborted" });
    await expect(
      h.port.decideApproval({ ...decideInput("deny"), note: "先复核" }),
    ).resolves.toBe(false);
    expect(h.approval.status).toBe("pending");
    expect(h.approvals.decide).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
    expect(h.evaluator.backfillByApprovalKey).not.toHaveBeenCalled();
    expect(h.toolCalls[0].status).toBe("awaiting_approval");
  });

  it("并发输家（decide 抛 AGENT_APPROVAL_ALREADY_DECIDED）⇒ false，不补副作用", async () => {
    const h = harness({
      decideError: Object.assign(new Error("already decided"), {
        errorCode: "AGENT_APPROVAL_ALREADY_DECIDED",
      }),
    });
    await expect(h.port.decideApproval(decideInput("deny"))).resolves.toBe(
      false,
    );
    expect(h.approvals.decide).toHaveBeenCalledTimes(1);
    expect(h.sessions.settleToolCallByApprovalId).not.toHaveBeenCalled();
    expect(h.queue.add).not.toHaveBeenCalled();
  });
});
