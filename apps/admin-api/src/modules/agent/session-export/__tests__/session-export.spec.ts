import { BadRequestException, ValidationPipe } from "@nestjs/common";
import type { ModuleRef } from "@nestjs/core";
import type { Response } from "express";

import { AppError } from "../../../../common/errors/app-error";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { EmployeeThreadService } from "../../../employee/employee-thread.service";
import { AgentDeliverablesService } from "../../deliverables/deliverables.service";
import type { AgentApproval } from "../../entities/agent-approval.entity";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { AgentStep } from "../../entities/agent-step.entity";
import type { AgentToolCall } from "../../entities/agent-tool-call.entity";
import type { AgentApprovalsService } from "../../runtime/agent-approvals.service";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import { AgentSessionExportController } from "../agent-session-export.controller";
import { AgentSessionExportService } from "../agent-session-export.service";
import { AgentSessionReportExportQueryDto } from "../dto/session-export.dto";
import {
  REPORT_TOOL_OUTPUT_MAX_CHARS,
  type SessionReportBundle,
} from "../session-export.types";
import {
  renderSessionHtml,
  renderSessionMarkdown,
  renderSessionReport,
} from "../session-report-renderer";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const SECRET_REVIEW_KEY =
  "revkey-9f8e7d6c5b4a3210fedcba98765432109f8e7d6c5b4a3210fedcba9876543210";

const validationPipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 42,
    username: "alice",
    email: "alice@example.com",
    role: UserRole.USER,
    isActive: true,
    ...overrides,
  };
}

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  const now = new Date("2026-12-26T10:00:00.000Z");
  return {
    id: SESSION_ID,
    createdBy: "user:alice",
    assignedToUserId: null,
    kind: "incident",
    status: "succeeded",
    title: "生产数据库延迟排查",
    titleSource: "user",
    titleGeneratedAt: null,
    titleMessageSeqs: [],
    triggerSource: "user:alice",
    parentSessionId: null,
    contextJson: {
      employeeId: "emp-001",
      employeeName: "值守巡检专员",
      versionId: "ver-002",
      versionLabel: "v3",
    },
    reviewKey: SECRET_REVIEW_KEY,
    scopeJson: {},
    budgetJson: null,
    resultJson: { conclusion: "已完成慢查询索引排查并通知值班团队。" },
    summary: "定位到订单表缺少联合索引，已提交修复建议。",
    errorMessage: null,
    totalSteps: 2,
    totalTokensIn: 1200,
    totalTokensOut: 450,
    totalToolCalls: 2,
    autoResumeCount: 0,
    backlogReenqueueCount: 0,
    contextFoldStreak: 0,
    contextFoldLedger: null,
    waitingFor: null,
    subagentTimeoutAt: null,
    startedAt: new Date("2026-12-26T10:00:05.000Z"),
    finishedAt: new Date("2026-12-26T10:01:20.000Z"),
    createdAt: now,
    updatedAt: new Date("2026-12-26T10:01:20.000Z"),
    cancelledBy: null,
    cancelReason: null,
    cancelReasonDetail: null,
    ...overrides,
  };
}

function makeBundle(
  overrides: Partial<SessionReportBundle> = {},
): SessionReportBundle {
  const step1: AgentStep = {
    id: "step-1",
    sessionId: SESSION_ID,
    seq: 1,
    role: "user",
    content:
      "请排查订单服务 P99 飙升，附带 Authorization: Bearer secret-token-abc1234567890",
    reasoning: null,
    toolCallsJson: null,
    toolCallId: null,
    tokensIn: 0,
    tokensOut: 0,
    latencyMs: 0,
    provider: null,
    model: null,
    costMicroUsd: null,
    promptVersion: null,
    summary: null,
    clientMessageId: null,
    createdAt: new Date("2026-12-26T10:00:06.000Z"),
  };
  const step2: AgentStep = {
    id: "step-2",
    sessionId: SESSION_ID,
    seq: 2,
    role: "assistant",
    content: "已检查执行器指标并定位慢查询根因。",
    reasoning: "先查最近失败日志，再比对执行器负载。",
    toolCallsJson: [],
    toolCallId: null,
    tokensIn: 1200,
    tokensOut: 450,
    latencyMs: 1850,
    provider: "openai",
    model: "gpt-4.1",
    costMicroUsd: 15_250,
    promptVersion: "v1",
    summary: null,
    clientMessageId: null,
    createdAt: new Date("2026-12-26T10:00:25.000Z"),
  };

  const tcOk: AgentToolCall = {
    id: "tc-1",
    sessionId: SESSION_ID,
    stepId: "step-2",
    toolCallId: "call_1",
    toolName: "query_metrics",
    tier: "read",
    argsJson: {
      service: "orders",
      apiKey: "sk-live-secret-9999999999999999",
      reviewKey: SECRET_REVIEW_KEY,
    },
    resultJson: {
      summary: "p99=1420ms",
      detail: "slow-query on orders_v2 (rows=85000, latency=1420ms)\n".repeat(
        80,
      ),
    },
    resultTruncated: false,
    status: "ok",
    errorMessage: null,
    approvalId: null,
    durationMs: 340,
    stateChangedAt: new Date("2026-12-26T10:00:20.000Z"),
    createdAt: new Date("2026-12-26T10:00:19.000Z"),
  };

  const tcErr: AgentToolCall = {
    id: "tc-2",
    sessionId: SESSION_ID,
    stepId: "step-2",
    toolCallId: "call_2",
    toolName: "restart_deployment",
    tier: "write",
    argsJson: { deployment: "orders-api" },
    resultJson: null,
    resultTruncated: false,
    status: "denied",
    errorMessage: "审批人拒绝在交易高峰期重启",
    approvalId: "apr-11111111-abcdef1234567890",
    durationMs: 12,
    stateChangedAt: new Date("2026-12-26T10:00:50.000Z"),
    createdAt: new Date("2026-12-26T10:00:30.000Z"),
  };

  const approval: AgentApproval = {
    id: "apr-row-1",
    approvalKey: "apr-11111111-abcdef1234567890",
    sessionId: SESSION_ID,
    toolName: "restart_deployment",
    reason: "需要重启 orders-api 以释放数据库连接池",
    argsDigest: "a".repeat(64),
    preview: null,
    status: "denied",
    scope: "once",
    policyFingerprint: "f".repeat(64),
    expiresAt: null,
    decidedBy: "bob",
    decidedAt: new Date("2026-12-26T10:00:50.000Z"),
    consumedAt: null,
    revokedAt: null,
    revokedBy: null,
    requiredApprovers: 1,
    cosignStatus: "none",
    createdAt: new Date("2026-12-26T10:00:30.000Z"),
  };

  return {
    exportedAt: "2026-12-26T12:00:00.000Z",
    session: makeSession(),
    steps: [step1, step2],
    toolCalls: [tcOk, tcErr],
    approvals: [approval],
    deliverables: [
      {
        turnSeq: 2,
        path: "reports/orders-p99-rca.md",
        display: "订单 P99 根因分析报告",
        source: "declared",
        added: 0,
        deleted: 0,
        binary: false,
        createdAt: "2026-12-26T10:01:00.000Z",
      },
      {
        turnSeq: 2,
        path: "sql/add-orders-idx.sql",
        display: "新增联合索引脚本",
        source: "changed",
        added: 18,
        deleted: 2,
        binary: false,
        createdAt: "2026-12-26T10:01:10.000Z",
      },
    ],
    deliverablesTruncated: false,
    deliverablesUnavailable: false,
    ...overrides,
  };
}

describe("session-report-renderer (W44-4)", () => {
  it("renders structured Markdown with metadata, deliverables, timeline, approvals, redaction and truncation notices", () => {
    const bundle = makeBundle();
    const md = renderSessionMarkdown(bundle);
    const payload = renderSessionReport(bundle, "markdown");

    expect(md).toContain("# Agent 会话执行报告：生产数据库延迟排查");
    expect(md).toContain("## 1. 会话元信息");
    expect(md).toContain("值守巡检专员 (emp-001) / v3 (ver-002)");
    expect(md).toContain("$0.0153");
    expect(md).toContain("## 2. 执行摘要与交付物清单");
    expect(md).toContain("reports/orders-p99-rca.md");
    expect(md).toContain("sql/add-orders-idx.sql");
    expect(md).toContain("+18 / -2");
    expect(md).toContain("## 3. 对话与步骤时间线");
    expect(md).toContain("### #1 · 用户输入");
    expect(md).toContain("### #2 · 助手回复");
    expect(md).toContain("query_metrics");
    expect(md).toContain("restart_deployment");
    expect(md).toContain("审批人拒绝在交易高峰期重启");
    expect(md).toContain("## 4. 审批与人工裁决记录");
    expect(md).toContain("| `restart_deployment` | 单次 | 已拒绝 | bob |");
    expect(md).toContain("## 5. 安全脱敏与截断声明");
    expect(md).toContain("安全截断提示");

    // 严禁泄露凭据与 reviewKey
    expect(md).not.toContain(SECRET_REVIEW_KEY);
    expect(md).not.toContain("secret-token-abc1234567890");
    expect(md).not.toContain("sk-live-secret-9999999999999999");
    expect(md).toContain('"apiKey": "[REDACTED]"');
    expect(md).toContain(REPORT_TOOL_OUTPUT_MAX_CHARS.toLocaleString("en-US"));

    expect(payload.filename).toMatch(
      /^agent-session-11111111-222-20261226\.md$/,
    );
    expect(payload.contentType).toBe("text/markdown; charset=utf-8");
    expect(payload.stats.truncatedToolOutputs).toBe(1);
    expect(payload.stats.failedToolCalls).toBe(1);
    expect(payload.stats.totalDeliverables).toBe(2);
    expect(payload.stats.totalCostMicroUsd).toBe(15_250);
  });

  it("renders self-contained printable HTML without CDN links and escapes XSS payloads", () => {
    const xss = '<script>alert("xss")</script><img src=x onerror=alert(1)>';
    const bundle = makeBundle({
      session: makeSession({
        title: `事故排查 ${xss}`,
        summary: `摘要含恶意脚本 ${xss}`,
        errorMessage: `错误含标签 ${xss}`,
      }),
      steps: [
        {
          id: "step-xss",
          sessionId: SESSION_ID,
          seq: 1,
          role: "user",
          content: `用户输入 ${xss}`,
          createdAt: new Date("2026-12-26T10:00:06.000Z"),
        },
      ],
      toolCalls: [],
      approvals: [
        {
          id: "apr-xss",
          approvalKey: "apr-key-xss",
          toolName: "deploy",
          status: "pending",
          reason: `理由 ${xss}`,
          createdAt: new Date("2026-12-26T10:00:10.000Z"),
        },
      ],
    });

    const html = renderSessionHtml(bundle);

    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("@media print");
    // 零外部 CDN / 零 script 标签
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/https?:\/\/[^"'\s]*cdn/i);
    expect(html).not.toContain("<img src=x onerror=alert(1)>");
    expect(html).toContain(
      "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;",
    );
    expect(html).not.toContain(SECRET_REVIEW_KEY);
  });

  it("reports cost as 未记录 when no step has costMicroUsd instead of faking $0", () => {
    const bundle = makeBundle({
      steps: [
        {
          id: "s-no-cost",
          sessionId: SESSION_ID,
          seq: 1,
          role: "assistant",
          content: "完成检查",
          tokensIn: 100,
          tokensOut: 50,
          costMicroUsd: null,
          createdAt: new Date("2026-12-26T10:00:06.000Z"),
        },
      ],
      toolCalls: [],
      approvals: [],
      deliverables: [],
    });

    const payload = renderSessionReport(bundle, "markdown");
    expect(payload.stats.totalCostMicroUsd).toBeNull();
    expect(payload.content).toContain("费用：未记录");
  });
});

describe("AgentSessionExportService & Controller (W44-4)", () => {
  function buildService(opts?: {
    session?: AgentSession;
    withDeliverables?: boolean;
    withThread?: boolean;
  }) {
    const session = opts?.session ?? makeSession();
    const sessions = {
      requireById: jest.fn(async (id: string) => {
        if (id !== session.id) {
          throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId: id });
        }
        return session;
      }),
      listSteps: jest.fn(async () => makeBundle().steps as AgentStep[]),
      listToolCalls: jest.fn(
        async () => makeBundle().toolCalls as AgentToolCall[],
      ),
    } as unknown as AgentSessionService;

    const approvals = {
      listForSession: jest.fn(
        async () => makeBundle().approvals as AgentApproval[],
      ),
    } as unknown as AgentApprovalsService;

    const deliverablesSvc = {
      getSessionDeliverableTurns: jest.fn(async () => ({
        turns: [
          {
            turnSeq: 2,
            declaredCount: 1,
            changedCount: 0,
            added: null,
            deleted: null,
            recordedAt: "2026-12-26T10:01:00.000Z",
          },
        ],
        truncated: false,
      })),
      getTurnDeliverables: jest.fn(async () => ({
        summary: { filesChanged: 1, added: 0, deleted: 0 },
        items: [
          {
            id: "deliv-1",
            sessionId: SESSION_ID,
            turnSeq: 2,
            path: "docs/postmortem.md",
            display: "事故复盘文档",
            added: 0,
            deleted: 0,
            binary: false,
            source: "declared" as const,
            beforeHash: null,
            afterHash: null,
            createdAt: "2026-12-26T10:01:00.000Z",
          },
        ],
      })),
    };

    const threadSvc = {
      findBySessionId: jest.fn(async () => ({
        id: "thread-1",
        employeeId: "emp-thread-1",
        employeeVersionId: "ver-thread-9",
        userId: 42,
        principalKind: "user",
        nodeId: null,
        status: "active",
        sessionCapabilities: [],
        sessionResourceScope: null,
      })),
    };

    const moduleRef = {
      get: jest.fn((token: unknown) => {
        if (token === AgentDeliverablesService && opts?.withDeliverables) {
          return deliverablesSvc;
        }
        if (token === EmployeeThreadService && opts?.withThread) {
          return threadSvc;
        }
        throw new Error("not registered");
      }),
    } as unknown as ModuleRef;

    const service = new AgentSessionExportService(
      sessions,
      approvals,
      moduleRef,
    );
    return { service, sessions, approvals, deliverablesSvc, threadSvc };
  }

  it("enforces strict ownership: non-owner USER gets 404, owner / assignee / ADMIN succeed", async () => {
    const session = makeSession({
      createdBy: "user:alice",
      assignedToUserId: 99,
    });
    const { service } = buildService({ session, withDeliverables: true });

    // 非属主 USER -> 404 AGENT_SESSION_NOT_FOUND
    await expect(
      service.exportMarkdown(
        SESSION_ID,
        makeUser({ id: 7, username: "mallory" }),
      ),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });

    // null viewer -> 404 fail-closed
    await expect(service.exportHtml(SESSION_ID, null)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });

    // 原发起人 USER -> 成功并包含交付物
    const ownerRes = await service.exportMarkdown(
      SESSION_ID,
      makeUser({ id: 42, username: "alice" }),
    );
    expect(ownerRes.content).toContain("docs/postmortem.md");
    expect(ownerRes.content).not.toContain(SECRET_REVIEW_KEY);

    // 交接只读接收人 USER -> 成功
    const assigneeRes = await service.exportHtml(
      SESSION_ID,
      makeUser({ id: 99, username: "charlie" }),
    );
    expect(assigneeRes.contentType).toBe("text/html; charset=utf-8");

    // ADMIN -> 成功
    const adminRes = await service.exportMarkdown(
      SESSION_ID,
      makeUser({ id: 1, username: "root", role: UserRole.ADMIN }),
    );
    expect(adminRes.stats.totalDeliverables).toBe(1);
  });

  it("gracefully resolves employee thread fallback and handles absent deliverables service", async () => {
    const session = makeSession({ contextJson: null });
    const { service } = buildService({
      session,
      withDeliverables: false,
      withThread: true,
    });

    const md = await service.exportMarkdown(
      SESSION_ID,
      makeUser({ id: 42, username: "alice" }),
    );
    expect(md.content).toContain("emp-thread-1 / ver-thread-9");
    expect(md.content).toContain("未挂载交付物服务");
  });

  it("validates query DTO strictly under global ValidationPipe settings", async () => {
    const ok1 = (await validationPipe.transform(
      { raw: "1", download: "0" },
      { type: "query", metatype: AgentSessionReportExportQueryDto },
    )) as AgentSessionReportExportQueryDto;
    expect(ok1.raw).toBe(true);
    expect(ok1.download).toBe(false);

    const ok2 = (await validationPipe.transform(
      { download: "true" },
      { type: "query", metatype: AgentSessionReportExportQueryDto },
    )) as AgentSessionReportExportQueryDto;
    expect(ok2.download).toBe(true);
    expect(ok2.raw).toBeUndefined();

    await expect(
      validationPipe.transform(
        { raw: "invalid" },
        { type: "query", metatype: AgentSessionReportExportQueryDto },
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      validationPipe.transform(
        { extraField: "1" },
        { type: "query", metatype: AgentSessionReportExportQueryDto },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it("writes JSON envelope by default, raw text with ?raw=1, and attachment with ?download=1", async () => {
    const { service } = buildService({ withDeliverables: true });
    const controller = new AgentSessionExportController(service);
    const alice = makeUser({ id: 42, username: "alice" });

    const makeMockRes = () => {
      const headers: Record<string, string> = {};
      const res = {
        headers,
        statusCode: 0,
        jsonBody: undefined as unknown,
        sentBody: undefined as unknown,
        setHeader: jest.fn((k: string, v: string) => {
          headers[k] = v;
        }),
        status: jest.fn((code: number) => {
          res.statusCode = code;
          return res;
        }),
        json: jest.fn((body: unknown) => {
          res.jsonBody = body;
          return res;
        }),
        send: jest.fn((body: unknown) => {
          res.sentBody = body;
          return res;
        }),
      };
      return res;
    };

    // 默认 JSON 模式
    const resJson = makeMockRes();
    await controller.exportMarkdown(
      SESSION_ID,
      {},
      alice,
      resJson as unknown as Response,
    );
    expect(resJson.statusCode).toBe(200);
    expect(resJson.headers["Cache-Control"]).toBe("no-store");
    expect(resJson.jsonBody).toMatchObject({
      code: 200,
      message: "success",
      data: {
        contentType: "text/markdown; charset=utf-8",
        filename: expect.stringMatching(/\.md$/),
      },
    });

    // ?raw=1 原始 HTML 模式（带防 XSS CSP 与 inline disposition）
    const resRawHtml = makeMockRes();
    await controller.exportHtml(
      SESSION_ID,
      { raw: true },
      alice,
      resRawHtml as unknown as Response,
    );
    expect(resRawHtml.headers["Content-Type"]).toBe("text/html; charset=utf-8");
    expect(resRawHtml.headers["Content-Disposition"]).toMatch(
      /^inline; filename=/,
    );
    expect(resRawHtml.headers["Content-Security-Policy"]).toContain(
      "default-src 'none'",
    );
    expect(typeof resRawHtml.sentBody).toBe("string");
    expect(resRawHtml.sentBody as string).toContain("<!DOCTYPE html>");

    // ?download=1 下载附件模式
    const resDownload = makeMockRes();
    await controller.exportMarkdown(
      SESSION_ID,
      { download: true },
      alice,
      resDownload as unknown as Response,
    );
    expect(resDownload.headers["Content-Type"]).toBe(
      "text/markdown; charset=utf-8",
    );
    expect(resDownload.headers["Content-Disposition"]).toMatch(
      /^attachment; filename="/,
    );
    expect(resDownload.sentBody as string).toContain("# Agent 会话执行报告：");

    // HTTP 缺 user（undefined）必须 fail-closed 404，不能被当成内部可信调用
    await expect(
      controller.exportMarkdown(
        SESSION_ID,
        {},
        undefined,
        makeMockRes() as unknown as Response,
      ),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
  });
});
