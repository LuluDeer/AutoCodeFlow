/**
 * 工作台读面模块层投影（单测 / 内存替身，无 DB/HTTP）。
 *
 * 直接调用 WorkbenchModule 里 WORKBENCH_SESSIONS_PORT 的 useFactory，钉住
 * listOwn / readSummary 的投影链：preview 原样透出、callId 唯一匹配才给、
 * decidedAt、usage（在 steps.slice(-50) 之前计算）、列表 kind/updatedAt。
 */
import type { ModuleRef } from "@nestjs/core";

import { WorkbenchModule } from "../workbench.module";
import { WORKBENCH_SESSIONS_PORT } from "../workbench-sessions.port";
import { AgentApprovalsService } from "../../agent/runtime/agent-approvals.service";
import { AgentSessionService } from "../../agent/runtime/agent-session.service";

const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const PREVIEW = '{"truncated":false,"args":"{\\"token\\":\\"[REDACTED]\\"}"}';

type Row = Record<string, any>;

interface SessionsRuntimePort {
  readSummary(id: string): Promise<Row>;
  listOwn(input: {
    createdBy: string;
    createdByAlias?: string | null;
    isAdmin?: boolean;
    page: number;
    pageSize: number;
  }): Promise<{ items: Row[]; total: number }>;
}

function sessionsFactory(): (ref: ModuleRef) => SessionsRuntimePort {
  const providers = (Reflect.getMetadata("providers", WorkbenchModule) ??
    []) as Array<{
    provide?: unknown;
    useFactory?: (ref: ModuleRef) => SessionsRuntimePort;
  }>;
  const found = providers.find((p) => p?.provide === WORKBENCH_SESSIONS_PORT);
  if (!found?.useFactory) {
    throw new Error("WORKBENCH_SESSIONS_PORT provider not found");
  }
  return found.useFactory;
}

function makePort(
  over: {
    steps?: Row[];
    toolCalls?: Row[];
    approvals?: Row[];
    session?: Row | null;
    listRows?: Row[];
  } = {},
) {
  const session =
    over.session === undefined
      ? {
          id: SESSION_ID,
          kind: "sop_authoring",
          status: "running",
          title: "workbench draft",
          resultJson: null,
          errorMessage: null,
          waitingFor: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        }
      : over.session;
  const sessions = {
    findById: jest.fn(async () => session),
    listSteps: jest.fn(async () => over.steps ?? []),
    listToolCalls: jest.fn(async () => over.toolCalls ?? []),
  };
  const approvals = {
    listForSession: jest.fn(async () => over.approvals ?? []),
  };
  const dataSource = {
    query: jest.fn(async (sql: string) =>
      sql.includes("COUNT(*)") ? [{ total: 1 }] : (over.listRows ?? []),
    ),
  };
  const ref = {
    get: jest.fn((token: unknown) => {
      if (token === AgentSessionService) return sessions;
      if (token === AgentApprovalsService) return approvals;
      return dataSource;
    }),
  } as unknown as ModuleRef;
  const port = sessionsFactory()(ref);
  return { port, sessions, approvals, dataSource };
}

function toolCall(over: Row): Row {
  return {
    toolName: "sop_publish",
    status: "awaiting_approval",
    errorMessage: null,
    resultJson: null,
    argsJson: { command: "never-expose-raw-args" },
    createdAt: "2026-01-01T00:00:00.000Z",
    stateChangedAt: null,
    toolCallId: "call-default",
    approvalId: null,
    ...over,
  };
}

describe("workbench module readSummary projection", () => {
  it("preview 原样透出；callId 只在 approvalId 恰好唯一匹配时给；decidedAt 透传", async () => {
    const toolCalls = [
      toolCall({
        toolName: "sop_publish",
        toolCallId: "call-unique",
        approvalId: "apr-unique",
      }),
      toolCall({
        toolName: "sop_publish",
        toolCallId: "call-dup-1",
        approvalId: "apr-dup",
      }),
      toolCall({
        toolName: "sop_publish",
        toolCallId: "call-dup-2",
        approvalId: "apr-dup",
      }),
      toolCall({
        toolName: "sop_publish",
        toolCallId: "call-other",
        approvalId: "apr-other",
      }),
      toolCall({
        toolName: "sop_publish",
        toolCallId: null,
        approvalId: "apr-null-callid",
      }),
    ];
    const approvals = [
      {
        approvalKey: "apr-unique",
        toolName: "sop_publish",
        status: "pending",
        reason: "release gate",
        decidedBy: null,
        decidedAt: null,
        preview: PREVIEW,
        argsDigest: "digest-unique",
        policyFingerprint: "never-expose-policy",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        approvalKey: "apr-dup",
        toolName: "sop_publish",
        status: "granted",
        reason: "release gate",
        decidedBy: "admin",
        decidedAt: "2026-01-03T00:00:00.000Z",
        preview: null,
        argsDigest: null,
        policyFingerprint: null,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        // 0 行匹配：即使存在同名 toolName 的调用，也不得按名字/时间猜。
        approvalKey: "apr-zero",
        toolName: "sop_publish",
        status: "pending",
        reason: "release gate",
        decidedBy: null,
        decidedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        approvalKey: "apr-null-callid",
        toolName: "sop_publish",
        status: "pending",
        reason: "release gate",
        decidedBy: null,
        decidedAt: null,
        preview: null,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const { port } = makePort({ toolCalls, approvals });
    const summary = await port.readSummary(SESSION_ID);
    const byKey = new Map(
      (summary.approvalItems as Row[]).map((item) => [item.approvalKey, item]),
    );

    expect(byKey.get("apr-unique")).toMatchObject({
      preview: PREVIEW,
      callId: "call-unique",
      decidedAt: null,
    });
    // 原样透出，不重新序列化 preview。
    expect(byKey.get("apr-unique").preview).toBe(PREVIEW);
    expect(byKey.get("apr-dup")).toMatchObject({
      preview: null,
      callId: null,
      decidedAt: "2026-01-03T00:00:00.000Z",
    });
    expect(byKey.get("apr-zero").callId).toBeNull();
    expect(byKey.get("apr-zero").preview).toBeNull();
    expect(byKey.get("apr-null-callid").callId).toBeNull();

    expect(summary.toolCalls[0]).toMatchObject({
      callId: "call-unique",
      approvalId: "apr-unique",
    });
    expect(summary.toolCalls[4]).toMatchObject({
      callId: null,
      approvalId: "apr-null-callid",
    });

    const serialized = JSON.stringify(summary);
    for (const forbidden of [
      "argsJson",
      "resultJson",
      "policyFingerprint",
      "never-expose-policy",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("approvalItems 投影 sessionGrantEligible：白名单三工具 true，其它 false", async () => {
    const approvals = [
      {
        approvalKey: "apr-stop",
        toolName: "stop_deployment",
        status: "pending",
      },
      {
        approvalKey: "apr-upgrade",
        toolName: "upgrade_deployment",
        status: "pending",
      },
      {
        approvalKey: "apr-rollback",
        toolName: "rollback_task_version",
        status: "pending",
      },
      {
        approvalKey: "apr-publish",
        toolName: "sop_publish",
        status: "pending",
      },
      { approvalKey: "apr-update", toolName: "update_task", status: "pending" },
      {
        approvalKey: "apr-unknown",
        toolName: "whatever_tool",
        status: "pending",
      },
    ];
    const { port } = makePort({ approvals });
    const summary = await port.readSummary(SESSION_ID);
    const byKey = new Map(
      (summary.approvalItems as Row[]).map((item) => [item.approvalKey, item]),
    );
    for (const key of ["apr-stop", "apr-upgrade", "apr-rollback"]) {
      expect(byKey.get(key).sessionGrantEligible).toBe(true);
    }
    for (const key of ["apr-publish", "apr-update", "apr-unknown"]) {
      expect(byKey.get(key).sessionGrantEligible).toBe(false);
    }
  });

  it("会话非 waiting_input（aborted 等）时 pending 单 canDecide/canWithdraw 均为 false（R33）", async () => {
    const approvals = [
      {
        approvalKey: "apr-pending",
        toolName: "update_task",
        status: "pending",
      },
      {
        approvalKey: "apr-granted",
        toolName: "update_task",
        status: "granted",
      },
      {
        approvalKey: "apr-expired",
        toolName: "update_task",
        status: "expired",
      },
    ];
    for (const status of [
      "aborted",
      "succeeded",
      "failed",
      "budget_exceeded",
      "running",
      "pending",
    ]) {
      const { port } = makePort({
        approvals,
        session: { id: SESSION_ID, kind: "sop_authoring", status },
      });
      const summary = await port.readSummary(SESSION_ID);
      const byKey = new Map(
        (summary.approvalItems as Row[]).map((item) => [
          item.approvalKey,
          item,
        ]),
      );
      // pending 行仍投影（可见），但不可决策/撤回；其它状态本来就不能操作
      expect(byKey.get("apr-pending")).toMatchObject({
        status: "pending",
        canDecide: false,
        canWithdraw: false,
      });
      expect(byKey.get("apr-granted")?.canDecide).toBe(false);
      expect(byKey.get("apr-expired")?.canDecide).toBe(false);
    }

    const waiting = makePort({
      approvals,
      session: {
        id: SESSION_ID,
        kind: "sop_authoring",
        status: "waiting_input",
      },
    });
    const waitingSummary = await waiting.port.readSummary(SESSION_ID);
    const waitingPending = (waitingSummary.approvalItems as Row[]).find(
      (item) => item.approvalKey === "apr-pending",
    );
    expect(waitingPending).toMatchObject({
      canDecide: true,
      canWithdraw: true,
    });

    // 会话行缺失：fail-closed
    const missing = makePort({ approvals, session: null });
    const missingPending = (
      (await missing.port.readSummary(SESSION_ID)).approvalItems as Row[]
    ).find((item) => item.approvalKey === "apr-pending");
    expect(missingPending).toMatchObject({
      canDecide: false,
      canWithdraw: false,
    });
  });

  it("usage 取最近一条 assistant 的有限 tokensIn；window/cache/reasoning 恒 null", async () => {
    const { port } = makePort({
      steps: [
        {
          seq: 1,
          role: "assistant",
          content: "a",
          tokensIn: 100,
          tokensOut: 20,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        {
          seq: 2,
          role: "user",
          content: "u",
          tokensIn: 500,
          tokensOut: 50,
          createdAt: "2026-01-01T00:01:00.000Z",
        },
        {
          seq: 3,
          role: "assistant",
          content: "b",
          tokensIn: 1200,
          tokensOut: 300,
          createdAt: "2026-01-01T00:02:00.000Z",
        },
        {
          // 最近一条 assistant 的 tokensIn 不是有限数 ⇒ 跳过，落到 seq=3。
          seq: 4,
          role: "assistant",
          content: "c",
          tokensIn: Number.NaN,
          tokensOut: 999,
          createdAt: "2026-01-01T00:03:00.000Z",
        },
        {
          seq: 5,
          role: "tool",
          content: "x",
          tokensIn: 300,
          tokensOut: 30,
          createdAt: "2026-01-01T00:04:00.000Z",
        },
      ],
    });
    const summary = await port.readSummary(SESSION_ID);
    expect(summary.usage).toEqual({
      total: 1200,
      window: null,
      input: 1200,
      output: 300,
      cache: null,
      reasoning: null,
    });
  });

  it("usage 在 steps.slice(-50) 之前计算：被截掉的最早 assistant 步仍可作来源", async () => {
    const steps: Row[] = [
      {
        seq: 1,
        role: "assistant",
        content: "old",
        tokensIn: 4321,
        tokensOut: 123,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      ...Array.from({ length: 50 }, (_, i) => ({
        seq: i + 2,
        role: "user",
        content: `u${i}`,
        tokensIn: 0,
        tokensOut: 0,
        createdAt: "2026-01-01T00:00:01.000Z",
      })),
    ];
    const { port } = makePort({ steps });
    const summary = await port.readSummary(SESSION_ID);
    expect(summary.steps).toHaveLength(50);
    expect(summary.steps[0].seq).toBe(2);
    expect(summary.usage).toEqual({
      total: 4321,
      window: null,
      input: 4321,
      output: 123,
      cache: null,
      reasoning: null,
    });
  });

  it("无可用 token 时 usage 为 null（不伪造 0 或窗口）；tokensOut 非有限数时 output 为 null", async () => {
    const noUsage = makePort({
      steps: [
        {
          seq: 1,
          role: "assistant",
          content: "a",
          tokensIn: Number.POSITIVE_INFINITY,
          tokensOut: 10,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        {
          seq: 2,
          role: "user",
          content: "u",
          tokensIn: 100,
          tokensOut: 10,
          createdAt: "2026-01-01T00:01:00.000Z",
        },
      ],
    });
    expect((await noUsage.port.readSummary(SESSION_ID)).usage).toBeNull();

    const badOutput = makePort({
      steps: [
        {
          seq: 1,
          role: "assistant",
          content: "a",
          tokensIn: 10,
          tokensOut: Number.NaN,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    expect((await badOutput.port.readSummary(SESSION_ID)).usage).toEqual({
      total: 10,
      window: null,
      input: 10,
      output: null,
      cache: null,
      reasoning: null,
    });
  });
});

describe("workbench module listOwn projection", () => {
  it("SQL 选 updatedAt，返回 kind/updatedAt，排序仍 createdAt DESC, id DESC", async () => {
    const { port, dataSource } = makePort({
      listRows: [
        {
          id: SESSION_ID,
          status: "running",
          title: "workbench draft",
          kind: "chat",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-03T00:00:00.000Z",
          sopId: null,
        },
      ],
    });
    const res = await port.listOwn({
      createdBy: "user:42",
      createdByAlias: "user:alice",
      isAdmin: false,
      page: 1,
      pageSize: 20,
    });
    const listSql = String(dataSource.query.mock.calls[0][0]);
    expect(listSql).toContain('s."updatedAt"');
    expect(listSql).toContain('ORDER BY s."createdAt" DESC, s.id DESC');
    expect(res.total).toBe(1);
    expect(res.items).toEqual([
      {
        sessionId: SESSION_ID,
        status: "running",
        title: "workbench draft",
        kind: "chat",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-03T00:00:00.000Z",
        sopId: null,
      },
    ]);
  });
});
