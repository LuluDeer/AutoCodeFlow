/**
 * W59-A2 · 审批行内改参（modifiedArgs）与结构化拒批引导（单测 / 内存替身）。
 *
 * 用真 `ApprovalCenterService` + 真 `AgentBoundaryService` + 真校验工具，
 * 只把仓储 / 底层审批服务 / 会话服务 / 审计 / 队列换成内存替身：证明分支逻辑、
 * 安全闸与审计字段成立，不证明真 PG / Redis 集成。
 */
import { getQueueToken } from "@nestjs/bullmq";
import { ConfigService } from "@nestjs/config";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentBoundaryService } from "../../agent/boundary/agent-boundary.service";
import {
  computeApprovalArgsDigest,
  computeApprovalPolicyFingerprint,
} from "../../agent/runtime/agent-approvals.service";
import { sanitizeArgs } from "../../agent/tools/agent-sanitize.util";
import { UserRole } from "../../users/entities/user.entity";
import { ApprovalCenterService } from "../approval-center.service";
import {
  APPROVAL_DECISION_REASON_MAX_LENGTH,
  APPROVAL_MODIFIED_ARGS_MAX_BYTES,
  normalizeApprovalDecisionReason,
  validateApprovalModifiedArgs,
} from "../approval-modified-args.util";

const ADMIN: AuthUser = {
  id: 99,
  username: "admin",
  email: "admin@autoflow.local",
  role: UserRole.ADMIN,
  isActive: true,
};
const BOB: AuthUser = {
  id: 7,
  username: "bob",
  email: "bob@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

const SESSION = "11111111-1111-4111-8111-111111111111";
const KEY = "apr-sess-1-abcdef1234567890";
const TASK_A = "aaaaaaaa-1111-4111-8111-111111111111";
const TASK_B = "bbbbbbbb-2222-4222-8222-222222222222";
const X = { taskId: TASK_A, patch: { title: "approved-X" } };
const Y = { taskId: TASK_A, patch: { title: "approved-Y" } };

const FP = computeApprovalPolicyFingerprint({
  writeRequiresApproval: true,
  dangerousRequiresApproval: true,
  allowDangerous: false,
  executableSourceGate: true,
});

function makeModuleRef(resolvers: Record<string, unknown>) {
  return {
    get: jest.fn((token: unknown) => {
      const key =
        typeof token === "string"
          ? token
          : (token as { name?: string } | null)?.name;
      return resolvers[key] ?? null;
    }),
  };
}

function fakeConfig(overrides: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    "agent.policy.writeRequiresApproval": true,
    "agent.policy.dangerousRequiresApproval": true,
    "agent.policy.allowDangerous": false,
    "agent.policy.executableSourceGate": true,
    "agent.policy.blockSelfApproval": false,
    ...overrides,
  };
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

function fakeRuleRepo() {
  return {
    find: jest.fn(async () => []),
    findOne: jest.fn(async () => null),
    save: jest.fn(async (e: any) => ({ id: "rule-1", ...e })),
    delete: jest.fn(async () => ({ affected: 1 })),
  };
}

interface HarnessOptions {
  modifiedArgs?: unknown;
  decision?: "approve" | "deny";
  reason?: string;
  reasonCategory?: string;
  sessionOverrides?: Record<string, unknown>;
  approvalOverrides?: Record<string, unknown>;
  configOverrides?: Record<string, unknown>;
  policyGateVerdict?: "allow" | "deny";
  delegations?: unknown[];
  actor?: AuthUser;
}

function harness(opts: HarnessOptions = {}) {
  const decision = opts.decision ?? "approve";
  const actor = opts.actor ?? ADMIN;
  const session = {
    id: SESSION,
    kind: "chat",
    createdBy: "user:alice",
    scopeJson: { unrestricted: true },
    status: "waiting_input",
    totalSteps: 1,
    ...opts.sessionOverrides,
  };
  const approval = {
    id: "row-1",
    approvalKey: KEY,
    sessionId: SESSION,
    toolName: "update_task",
    status: "pending",
    scope: "once",
    policyFingerprint: FP,
    argsDigest: computeApprovalArgsDigest(X),
    preview: JSON.stringify({
      truncated: false,
      args: JSON.stringify(sanitizeArgs(X)),
    }),
    reason: "write 类工具需人工审批",
    requiredApprovers: 1,
    cosignStatus: "none",
    decidedBy: null,
    decidedAt: null,
    consumedAt: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    ...opts.approvalOverrides,
  };

  const approvals = {
    findByKey: jest.fn(async () => approval),
    decide: jest.fn(async (_id: string, status: string) => ({
      ...approval,
      status,
      decidedBy: actor.username,
      decidedAt: new Date(),
    })),
    hasPendingForSession: jest.fn(async () => false),
    listForSession: jest.fn(async () => [approval]),
  };
  const sessions = {
    findById: jest.fn(async () => session),
    settleToolCallByApprovalId: jest.fn(async () => 0),
  };
  const audit = { log: jest.fn(async () => undefined) };
  const queue = { add: jest.fn(async () => "job-1") };
  const config = fakeConfig(opts.configOverrides);
  const boundary = new AgentBoundaryService(config);
  const policyGate = {
    apply: jest.fn(async () =>
      opts.policyGateVerdict === "deny"
        ? {
            kind: "DENY",
            reason: "needs_approval",
            message: "工具权限规则显式拒绝该参数",
          }
        : { kind: "ALLOW", spec: { name: "update_task", tier: "write" } },
    ),
  };
  const delegationService = {
    effectiveFor: jest.fn(async () => opts.delegations ?? []),
  };
  const moduleRef = makeModuleRef({
    AgentApprovalsService: approvals,
    AgentSessionService: sessions,
    AgentBoundaryService: boundary,
    ToolPolicyGateCollaborator: policyGate,
    ApprovalDelegationService: delegationService,
    [getQueueToken("agent-jobs")]: queue,
  });

  const service = new ApprovalCenterService(
    fakeRuleRepo() as any,
    { query: jest.fn(async () => []) } as any,
    audit as any,
    config,
    moduleRef as any,
    null,
    null,
    null,
  );

  const dto: any = {
    items: [{ source: "agent_approval", id: KEY }],
    decision,
    ...(opts.reason !== undefined ? { reason: opts.reason } : {}),
    ...(opts.reasonCategory !== undefined
      ? { reasonCategory: opts.reasonCategory }
      : {}),
    ...(opts.modifiedArgs !== undefined
      ? { modifiedArgs: opts.modifiedArgs }
      : {}),
  };

  const run = async () => {
    let caught: unknown = null;
    let result: any = null;
    try {
      result = await service.batchDecide(actor, dto);
    } catch (err: unknown) {
      caught = err;
    }
    const decisionAudit = (audit.log.mock.calls as unknown[][])
      .map((c) => c[0] as { detail?: Record<string, unknown> })
      .find((c) => c.detail?.scope === "item");
    return { caught, result, item: result?.results?.[0], decisionAudit };
  };

  return {
    service,
    approvals,
    sessions,
    audit,
    queue,
    boundary,
    policyGate,
    approval,
    session,
    run,
  };
}

describe("W59-A2 · modifiedArgs 结构校验（fail-closed）", () => {
  it("正常对象通过并产出规范化摘要与深拷贝", () => {
    const source = { taskId: TASK_A, patch: { title: "new" } };
    const out = validateApprovalModifiedArgs(source);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value).toEqual(source);
    expect(out.value).not.toBe(source);
    expect(out.digest).toBe(computeApprovalArgsDigest(source));
  });

  it("超字节上限 / 顶层键数超限 / 递归键数超限 / 深度超限一律拒绝", () => {
    const oversized = {
      taskId: TASK_A,
      patch: { title: "x".repeat(APPROVAL_MODIFIED_ARGS_MAX_BYTES) },
    };
    expect(validateApprovalModifiedArgs(oversized).ok).toBe(false);
    expect(
      validateApprovalModifiedArgs(
        Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`k${i}`, i])),
      ).ok,
    ).toBe(false);
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 15; i += 1) deep = { nested: deep };
    expect(validateApprovalModifiedArgs(deep).ok).toBe(false);
  });

  it("原型污染键在顶层与嵌套层均拒绝", () => {
    expect(
      validateApprovalModifiedArgs(
        JSON.parse('{"__proto__":{"polluted":true},"taskId":"a"}'),
      ).ok,
    ).toBe(false);
    expect(
      validateApprovalModifiedArgs(
        JSON.parse('{"taskId":"a","patch":{"constructor":"evil"}}'),
      ).ok,
    ).toBe(false);
  });

  it("数组 / 标量 / undefined / NaN / 循环引用均拒绝", () => {
    expect(validateApprovalModifiedArgs([1, 2]).ok).toBe(false);
    expect(validateApprovalModifiedArgs("not-an-object").ok).toBe(false);
    expect(validateApprovalModifiedArgs({ a: undefined }).ok).toBe(false);
    expect(validateApprovalModifiedArgs({ a: Number.NaN }).ok).toBe(false);
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(validateApprovalModifiedArgs(cyclic).ok).toBe(false);
  });
});

describe("W59-A2 · ApprovalCenterService.batchDecide 行内改参", () => {
  it("正常改参批准：落 modifiedArgs、审计含 before/after 脱敏摘要与审批人、结果含生效摘要", async () => {
    const h = harness({ modifiedArgs: Y });
    const { item, decisionAudit, caught } = await h.run();
    expect(caught).toBeNull();
    expect(item.ok).toBe(true);
    expect(item.modifiedArgsApplied).toBe(true);
    expect(item.modifiedArgsDigest).toBe(computeApprovalArgsDigest(Y));
    expect(h.approvals.decide).toHaveBeenCalledWith(
      KEY,
      "granted",
      "admin",
      undefined,
      {
        deriveSessionGrant: false,
        modifiedArgs: Y,
      },
    );
    const detail = decisionAudit?.detail as any;
    expect(detail.modifiedArgs.applied).toBe(true);
    expect(detail.modifiedArgs.modifiedBy).toBe("admin");
    expect(detail.modifiedArgs.before.argsDigest).toBe(
      computeApprovalArgsDigest(X),
    );
    expect(detail.modifiedArgs.after.argsDigest).toBe(
      computeApprovalArgsDigest(Y),
    );
    expect(detail.modifiedArgs.before.preview).toContain("approved-X");
    expect(detail.modifiedArgs.after.preview).toContain("approved-Y");
  });

  it("改参命中不可覆写命令黑名单：拒绝批准、底层 decide 不调用", async () => {
    const h = harness({
      approvalOverrides: { toolName: "trigger_task" },
      modifiedArgs: { taskId: TASK_A, params: { cmd: "id; rm -rf /" } },
    });
    const { item } = await h.run();
    expect(item.ok).toBe(false);
    expect(item.errorCode).toBe(
      ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_REJECTED,
    );
    expect(item.message).toContain("不可覆盖命令黑名单");
    expect(h.approvals.decide).not.toHaveBeenCalled();
  });

  it("改参越出会话 scope：拒绝批准", async () => {
    const h = harness({
      sessionOverrides: { scopeJson: { tasks: [TASK_A] } },
      modifiedArgs: { taskId: TASK_B, patch: { title: "out-of-scope" } },
    });
    const { item } = await h.run();
    expect(item.ok).toBe(false);
    expect(item.errorCode).toBe(
      ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_REJECTED,
    );
    expect(item.message).toContain("不在本会话作用域内");
    expect(h.approvals.decide).not.toHaveBeenCalled();
  });

  it("改参触发工具权限规则 deny：拒绝批准并给明确错误码", async () => {
    const h = harness({ modifiedArgs: Y, policyGateVerdict: "deny" });
    const { item } = await h.run();
    expect(item.ok).toBe(false);
    expect(item.errorCode).toBe(
      ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_REJECTED,
    );
    expect(item.message).toContain("工具权限规则显式拒绝");
    expect(h.approvals.decide).not.toHaveBeenCalled();
  });

  it("改参不能绕过四眼原则（自批仍被拒）", async () => {
    const h = harness({
      sessionOverrides: { createdBy: "user:admin" },
      configOverrides: { "agent.policy.blockSelfApproval": true },
      modifiedArgs: Y,
    });
    const { item } = await h.run();
    expect(item.ok).toBe(false);
    expect(item.errorCode).toBe(ErrorCode.AGENT_APPROVAL_SELF_DENIED);
    expect(h.approvals.decide).not.toHaveBeenCalled();
  });

  it("改参不能绕过第二人规则（会签单不支持行内改参）", async () => {
    const h = harness({
      approvalOverrides: { requiredApprovers: 2, cosignStatus: "none" },
      modifiedArgs: Y,
    });
    const { item } = await h.run();
    expect(item.ok).toBe(false);
    expect(item.errorCode).toBe(
      ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_NOT_ALLOWED,
    );
    expect(item.message).toContain("第二人规则");
    expect(h.approvals.decide).not.toHaveBeenCalled();
  });

  it("委托代办不支持改参（fail-closed）", async () => {
    const h = harness({
      actor: BOB,
      delegations: [
        {
          id: "del-1",
          delegatorUserId: "99",
          delegatorRole: UserRole.ADMIN,
          delegateUserId: "7",
          sourceScope: "all",
          startsAt: new Date(Date.now() - 3600_000),
          endsAt: new Date(Date.now() + 3600_000),
          enabled: true,
        },
      ],
      modifiedArgs: Y,
    });
    const { item } = await h.run();
    expect(item.ok).toBe(false);
    expect(item.errorCode).toBe(
      ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_NOT_ALLOWED,
    );
    expect(item.message).toContain("委托代办");
    expect(h.approvals.decide).not.toHaveBeenCalled();
  });

  it("策略指纹变更时改参批准被拒（fail-closed）", async () => {
    const h = harness({
      approvalOverrides: { policyFingerprint: "f".repeat(64) },
      modifiedArgs: Y,
    });
    const { item } = await h.run();
    expect(item.ok).toBe(false);
    expect(item.errorCode).toBe(
      ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_REJECTED,
    );
    expect(item.message).toContain("策略指纹");
    expect(h.approvals.decide).not.toHaveBeenCalled();
  });

  it("越界 / 畸形 modifiedArgs 400；拒绝决策或批量场景传 modifiedArgs 400", async () => {
    const oversized = harness({
      modifiedArgs: { a: "x".repeat(APPROVAL_MODIFIED_ARGS_MAX_BYTES) },
    });
    const oversizedRun = await oversized.run();
    expect((oversizedRun.caught as AppError).errorCode).toBe(
      ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_INVALID,
    );
    expect((oversizedRun.caught as AppError).getStatus()).toBe(400);

    const proto = harness({
      modifiedArgs: JSON.parse('{"__proto__":{"x":1},"a":1}'),
    });
    expect(((await proto.run()).caught as AppError)?.errorCode).toBe(
      ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_INVALID,
    );

    const onDeny = harness({ decision: "deny", modifiedArgs: Y });
    expect(((await onDeny.run()).caught as AppError)?.errorCode).toBe(
      ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_NOT_ALLOWED,
    );
  });

  it("未传 modifiedArgs 时行为与旧版逐字一致（decide 入参与审计 detail 无改参字段）", async () => {
    const h = harness();
    const { item, decisionAudit } = await h.run();
    expect(item.ok).toBe(true);
    expect(item.modifiedArgsApplied).toBeUndefined();
    expect(item.modifiedArgsDigest).toBeUndefined();
    expect(h.approvals.decide).toHaveBeenCalledWith(
      KEY,
      "granted",
      "admin",
      undefined,
      { deriveSessionGrant: false },
    );
    expect(decisionAudit?.detail?.modifiedArgs).toBeUndefined();
  });

  it("纵深防御：待批行被外部写入 modifiedArgs 且本次未传改参 → 拒批（fail-closed）", async () => {
    const h = harness({ approvalOverrides: { modifiedArgs: Y } });
    const { item } = await h.run();
    expect(item.ok).toBe(false);
    expect(item.errorCode).toBe(
      ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_REJECTED,
    );
    expect(item.message).toContain("未授权的改参");
    expect(h.approvals.decide).not.toHaveBeenCalled();
  });

  it("拒批引导：原因分类 + 规范化（脱敏 / 截断）reason 落审计并回显引导", async () => {
    const rawReason =
      "token=sk-live-supersecretvalue123 " +
      "很".repeat(APPROVAL_DECISION_REASON_MAX_LENGTH + 50);
    const h = harness({
      decision: "deny",
      reason: rawReason,
      reasonCategory: "policy_violation",
    });
    const { item, decisionAudit } = await h.run();
    expect(item.ok).toBe(true);
    expect(item.reasonCategory).toBe("policy_violation");
    expect(item.denyGuidance.label).toBe("违反策略");
    expect(item.denyGuidance.suggestion).toBeTruthy();
    const detail = decisionAudit?.detail as any;
    expect(detail.reasonCategory).toBe("policy_violation");
    expect(detail.reasonTruncated).toBe(true);
    expect(detail.reason.length).toBeLessThanOrEqual(
      APPROVAL_DECISION_REASON_MAX_LENGTH,
    );
    expect(detail.reason).not.toContain("sk-live-supersecretvalue123");
  });

  it("approve 时传 reasonCategory 直接 400", async () => {
    const h = harness({ reasonCategory: "other" });
    const { caught } = await h.run();
    expect((caught as AppError)?.errorCode).toBe(
      ErrorCode.APPROVAL_CENTER_DENY_CATEGORY_NOT_ALLOWED,
    );
  });

  it("normalizeApprovalDecisionReason 去控制字符 / 空串 / 脱敏", () => {
    expect(normalizeApprovalDecisionReason("  \u0000  ")).toEqual({
      text: null,
      truncated: false,
    });
    const normalized = normalizeApprovalDecisionReason(
      "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc",
    );
    expect(normalized.text).not.toContain("eyJhbGci");
  });
});
