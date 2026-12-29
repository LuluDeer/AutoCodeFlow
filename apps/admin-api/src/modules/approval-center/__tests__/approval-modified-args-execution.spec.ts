/**
 * W59-A2 · 改参真正作用到后续执行（单测 / 内存替身）。
 *
 * 真 `ToolExecutorService.execute` + 真 `AgentBoundaryService` + 真
 * `AgentApprovalsService`（consume / decide 全走生产逻辑），只把仓储 / API /
 * 通知 / 会话服务换成内存替身。证明：审批单身份仍按原始参数派生与领取，
 * 但生效参数替代原始入参通过全部闸门并实际调用；未改参时逐字不变。
 */
import { ConfigService } from "@nestjs/config";

import { AgentBoundaryService } from "../../agent/boundary/agent-boundary.service";
import type { AgentSession } from "../../agent/entities/agent-session.entity";
import type { AgentToolCall } from "../../agent/entities/agent-tool-call.entity";
import {
  AgentApprovalsService,
  computeApprovalArgsDigest,
  computeApprovalPolicyFingerprint,
} from "../../agent/runtime/agent-approvals.service";
import { ToolExecutorService } from "../../agent/tools/tool-executor.service";
import { toolLedger } from "../../agent/tools/__tests__/tool-ledger.fixture";

type Row = Record<string, unknown> & {
  id: string;
  approvalKey: string;
  sessionId: string;
  toolName: string;
  status: string;
  scope: string;
  argsDigest: string | null;
  policyFingerprint: string | null;
  modifiedArgs?: Record<string, unknown> | null;
};

const SESSION = "11111111-1111-4111-8111-111111111111";
const STEP_ID = "step-approved";
const TOOL = "update_task";
const TOOL_CALL_ID = "call-1";
const TASK_A = "aaaaaaaa-1111-4111-8111-111111111111";
const X = { taskId: TASK_A, patch: { title: "approved-X" } };
const Y = { taskId: TASK_A, patch: { title: "approved-Y" } };
const FP = computeApprovalPolicyFingerprint({
  writeRequiresApproval: true,
  dangerousRequiresApproval: true,
  allowDangerous: false,
  executableSourceGate: true,
});

function approvalRepo(seed: Row[]) {
  const rows = [...seed];
  let seq = 0;
  const matches = (where: Record<string, unknown>, row: Row): boolean =>
    Object.entries(where).every(([key, value]) => row[key] === value);
  return {
    rows,
    create: (input: Partial<Row>) => ({ ...input }) as Row,
    save: async (input: Row) => {
      const saved = { ...input, id: input.id ?? `apr-row-${++seq}` };
      rows.push(saved);
      return saved;
    },
    findOne: async ({ where }: { where: Record<string, unknown> }) =>
      rows.find((row) => matches(where, row)) ?? null,
    find: async ({ where }: { where: Record<string, unknown> }) =>
      rows.filter((row) => matches(where, row)),
    update: async (
      where: Record<string, unknown>,
      patch: Partial<Row>,
    ): Promise<{ affected: number }> => {
      const found = rows.filter((row) => matches(where, row));
      found.forEach((row) => Object.assign(row, patch));
      return { affected: found.length };
    },
  };
}

function harness(
  opts: {
    toolName?: string;
    originalArgs?: Record<string, unknown>;
    modifiedArgs?: Record<string, unknown> | null;
  } = {},
) {
  const toolName = opts.toolName ?? TOOL;
  const originalArgs = opts.originalArgs ?? X;
  const approvalsSvc = new AgentApprovalsService({} as never);
  const keyX = approvalsSvc.buildKey(SESSION, toolName, originalArgs);
  const repo = approvalRepo([
    {
      id: "apr-row-x",
      approvalKey: keyX,
      sessionId: SESSION,
      toolName,
      status: "granted",
      scope: "once",
      argsDigest: computeApprovalArgsDigest(originalArgs),
      policyFingerprint: FP,
      modifiedArgs: opts.modifiedArgs === undefined ? null : opts.modifiedArgs,
      reason: "write 类工具需人工审批",
      preview: null,
      decidedBy: "admin",
      decidedAt: new Date("2026-01-01T00:00:00Z"),
      consumedAt: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      expiresAt: null,
    } as Row,
  ]);
  const approvals = new AgentApprovalsService(repo as never);

  const config = {
    get: (key: string) => {
      if (key === "agent.policy.writeRequiresApproval") return true;
      if (key === "agent.policy.executableSourceGate") return true;
      return undefined;
    },
  };
  const boundary = new AgentBoundaryService(config as unknown as ConfigService);
  const boundaryCheck = jest.spyOn(boundary, "check");
  const ledger = toolLedger();
  jest.spyOn(ledger.service, "markWaiting").mockResolvedValue(undefined);
  ledger.rows.push({
    id: "row-c1",
    sessionId: SESSION,
    stepId: STEP_ID,
    toolCallId: TOOL_CALL_ID,
    toolName,
    tier: "write",
    status: "awaiting_approval",
    approvalId: keyX,
    argsJson: JSON.stringify(originalArgs),
    resultJson: null,
    errorMessage: null,
  } as unknown as AgentToolCall);

  const api = {
    invoke: jest.fn(async () => ({ data: { ok: true }, isError: false })),
  };
  const notify = { approvalRequested: jest.fn(async () => undefined) };
  const sops = {
    getBySlug: jest.fn(async () => ({ id: "sop-1" })),
    getClarificationScopeInfo: jest.fn(async () => null),
  };
  const executor = new ToolExecutorService(
    boundary,
    ledger.service,
    api as never,
    notify as never,
    approvals as never,
    sops as never,
  );
  const consumeSpy = jest.spyOn(approvals, "consume");
  const findByKeySpy = jest.spyOn(approvals, "findByKey");
  const session = {
    id: SESSION,
    kind: "chat",
    scopeJson: { unrestricted: true },
    status: "waiting_input",
  } as unknown as AgentSession;
  const call = {
    id: TOOL_CALL_ID,
    function: { name: toolName, arguments: JSON.stringify(originalArgs) },
  };
  return {
    executor,
    approvals,
    repo,
    boundary,
    boundaryCheck,
    api,
    session,
    call,
    keyX,
    consumeSpy,
    findByKeySpy,
  };
}

describe("W59-A2 · 执行体消费审批行内改参", () => {
  it("granted 行带 modifiedArgs：以生效参数重跑 boundary 与实际调用，approvalKey/consume 仍按原始入参同单", async () => {
    const h = harness({ modifiedArgs: Y });
    const result = await h.executor.execute(h.session, h.call, STEP_ID);

    expect(result.content).not.toContain("调用被拒绝");
    expect(h.findByKeySpy).toHaveBeenCalledWith(h.keyX);
    expect(h.boundaryCheck).toHaveBeenCalledWith(
      h.session,
      TOOL,
      Y,
      expect.any(Number),
      h.keyX,
    );
    expect(h.api.invoke).toHaveBeenCalledTimes(1);
    expect((h.api.invoke.mock.calls as unknown[][])[0]?.[1]).toEqual(Y);
    expect(h.consumeSpy).toHaveBeenCalledWith(h.keyX, FP);
    expect(h.repo.rows[0].status).toBe("consumed");
    expect(h.repo.rows[0].modifiedArgs).toEqual(Y);
  });

  it("对照组：modifiedArgs 为 null 时行为与旧版一致（按原始参数执行并 consume 同单）", async () => {
    const h = harness({ modifiedArgs: null });
    const result = await h.executor.execute(h.session, h.call, STEP_ID);

    expect(result.content).not.toContain("调用被拒绝");
    expect(h.boundaryCheck).toHaveBeenCalledWith(
      h.session,
      TOOL,
      X,
      expect.any(Number),
      h.keyX,
    );
    expect((h.api.invoke.mock.calls as unknown[][])[0]?.[1]).toEqual(X);
    expect(h.consumeSpy).toHaveBeenCalledWith(h.keyX, FP);
  });

  it("改参在执行前重跑 boundary 命中不可覆写命令黑名单：拒绝、零副作用、不 consume", async () => {
    const h = harness({
      toolName: "trigger_task",
      originalArgs: { taskId: TASK_A, params: { cmd: "echo safe" } },
      modifiedArgs: { taskId: TASK_A, params: { cmd: "id; rm -rf /" } },
    });
    const result = await h.executor.execute(h.session, h.call, STEP_ID);

    expect(result.content).toContain("调用被拒绝");
    expect(result.content).toContain("不可覆盖命令黑名单");
    expect(h.api.invoke).not.toHaveBeenCalled();
    expect(h.consumeSpy).not.toHaveBeenCalled();
    expect(h.repo.rows[0].status).toBe("granted");
  });
});

describe("W59-A2 · AgentApprovalsService.decide 条件 UPDATE 同写 modifiedArgs", () => {
  it("带 modifiedArgs 批准：与 status=granted 同一次 UPDATE 落库，且不派生会话级免审行", async () => {
    const h = harness({ modifiedArgs: null });
    h.repo.rows[0].status = "pending";
    const updateSpy = jest.spyOn(h.repo, "update");
    const row = await h.approvals.decide(
      h.keyX,
      "granted",
      "admin",
      undefined,
      {
        deriveSessionGrant: false,
        modifiedArgs: Y,
      },
    );
    expect(row?.status).toBe("granted");
    expect(row?.modifiedArgs).toEqual(Y);
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy.mock.calls[0]?.[1]).toMatchObject({
      status: "granted",
      modifiedArgs: Y,
    });
    expect(h.repo.rows.some((r) => r.scope === "session")).toBe(false);
  });

  it("未传 modifiedArgs 时 UPDATE 载荷不含该键（旧行为逐字不变）", async () => {
    const h = harness({ modifiedArgs: null });
    h.repo.rows[0].status = "pending";
    const updateSpy = jest.spyOn(h.repo, "update");
    await h.approvals.decide(h.keyX, "granted", "admin", undefined, {
      deriveSessionGrant: false,
    });
    const patch = updateSpy.mock.calls[0]?.[1] as Record<string, unknown>;
    expect("modifiedArgs" in patch).toBe(false);
    expect(h.repo.rows[0].modifiedArgs).toBeNull();
  });
});
