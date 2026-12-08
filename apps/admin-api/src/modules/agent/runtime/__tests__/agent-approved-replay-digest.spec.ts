/**
 * R265 防御性回归 · 审批后重放的「落库 argsDigest 与真实入参不一致」
 *
 * 来源：`artifacts/verification/r265-replay-audit-digest-gap.md` 的
 * 「最小红例建议」。只读审计结论：一次性审批的授权身份来自 execute 入口按
 * 真实入参重算的 `approvalKey`，consume 根本不读落库 `argsDigest`。本 spec
 * 把「身份来自真实入参、与落库 digest 无关」钉成可执行断言。
 *
 * 场景：批准时 args = X（granted 单 key(X) + digest(X)），批准之后
 * `agent_steps.toolCallsJson` 中同一 (stepId, toolCallId) 的 arguments 被
 * 改写成 Y。重启重放必须 fail-closed：执行体收到 Y、键重算为 key(Y)、X 的
 * 单不被 consume、Y 走新审批（NEED_APPROVAL），绝不以 X 的授权产生副作用。
 *
 * 验证级别：**单测 / 内存替身**。用的是真 `replayApprovedToolCalls` +
 * 真 `ToolExecutorService.execute` + 真 `AgentApprovalsService`，只把 repo、
 * api、sessionService 换成内存替身；证明分支逻辑，不证明真 PG/Redis 集成。
 */
import { ConfigService } from "@nestjs/config";

import { AgentBoundaryService } from "../../boundary/agent-boundary.service";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { AgentToolCall } from "../../entities/agent-tool-call.entity";
import { ToolExecutorService } from "../../tools/tool-executor.service";
import { toolLedger } from "../../tools/__tests__/tool-ledger.fixture";
import {
  replayApprovedToolCalls,
  type ApprovedReplayPorts,
} from "../agent-approved-replay.collaborator";
import {
  AgentApprovalsService,
  computeApprovalArgsDigest,
  computeApprovalPolicyFingerprint,
} from "../agent-approvals.service";

type Row = Record<string, unknown> & {
  id: string;
  approvalKey: string;
  sessionId: string;
  toolName: string;
  status: string;
  scope: string;
  argsDigest: string | null;
  policyFingerprint: string | null;
};

const SESSION = "11111111-1111-4111-8111-111111111111";
const STEP_ID = "step-approved";
const TOOL = "update_task";
const TOOL_CALL_ID = "call-1";
const X = {
  taskId: "aaaaaaaa-1111-4111-8111-111111111111",
  patch: { title: "approved-X" },
};
const Y = {
  taskId: "bbbbbbbb-2222-4222-8222-222222222222",
  patch: { title: "injected-Y" },
};

const FP = computeApprovalPolicyFingerprint({
  writeRequiresApproval: true,
  dangerousRequiresApproval: true,
  allowDangerous: false,
  executableSourceGate: true,
});

/** 只替换仓储，审批服务/执行体的生产逻辑全部走真实现。 */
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

/**
 * @param toolCallsArguments `agent_steps.toolCallsJson` 里该 tool_call 的原文
 *   —— X 是「未篡改」对照，Y 是「批准后被改写」的攻击场景。
 */
function harness(toolCallsArguments: string) {
  const approvalsSvc = new AgentApprovalsService({} as never);
  const keyX = approvalsSvc.buildKey(SESSION, TOOL, X);
  const keyY = approvalsSvc.buildKey(SESSION, TOOL, Y);
  const digestX = computeApprovalArgsDigest(X);
  const digestY = computeApprovalArgsDigest(Y);

  const repo = approvalRepo([
    {
      id: "apr-row-x",
      approvalKey: keyX,
      sessionId: SESSION,
      toolName: TOOL,
      status: "granted",
      scope: "once",
      argsDigest: digestX,
      policyFingerprint: FP,
      // 台账 argsJson 留 X 的脱敏副本当诱饵：执行体若从这里取参就会红。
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
  const ledger = toolLedger();
  // 申请新审批单的路径会 markWaiting；工具 ledger fixture 的 sessions 仓储
  // 没有 update()，这里显式替掉（真实 ToolExecutor/approvals 逻辑仍全走实现）。
  jest.spyOn(ledger.service, "markWaiting").mockResolvedValue(undefined);
  // 预置台账行：让 execute 把「就地更新」当作真实路径（重放声明与库里事实一致）。
  ledger.rows.push({
    id: "row-c1",
    sessionId: SESSION,
    stepId: STEP_ID,
    toolCallId: TOOL_CALL_ID,
    toolName: TOOL,
    tier: "write",
    status: "awaiting_approval",
    approvalId: keyX,
    argsJson: JSON.stringify(X),
    resultJson: null,
    errorMessage: null,
  } as unknown as AgentToolCall);
  const api = {
    invoke: jest.fn(
      async (_spec: unknown, _args: Record<string, unknown>) =>
        ({ data: { ok: true }, isError: false }) as never,
    ),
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

  const session = {
    id: SESSION,
    kind: "chat",
    scopeJson: { unrestricted: true },
    status: "waiting_input",
  } as unknown as AgentSession;
  const originalCall = {
    id: TOOL_CALL_ID,
    function: { name: TOOL, arguments: toolCallsArguments },
  };
  const sessionService = {
    listToolCalls: jest.fn(async () => [...ledger.rows]),
    listSteps: jest.fn(async () => [
      { id: STEP_ID, toolCallsJson: [originalCall] },
    ]),
    updateToolCallByToolCallId: jest.fn(async () => true),
  };
  const ports: ApprovedReplayPorts = {
    sessionService: sessionService as never,
    approvals: approvals as never,
    toolExecutor: executor as never,
    logger: { warn: jest.fn() } as never,
  };

  const executeSpy = jest.spyOn(executor, "execute");
  const findByKeySpy = jest.spyOn(approvals, "findByKey");
  const requestSpy = jest.spyOn(approvals, "request");
  const consumeSpy = jest.spyOn(approvals, "consume");

  return {
    ports,
    session,
    originalCall,
    approvals,
    repo,
    api,
    keyX,
    keyY,
    digestX,
    digestY,
    executeSpy,
    findByKeySpy,
    requestSpy,
    consumeSpy,
  };
}

describe("R265 · 审批后重放：授权身份来自真实入参，不来自落库 digest", () => {
  it("批准 X 后把 toolCallsJson 改写成 Y：执行 Y、重建 key(Y)、X 未 consume、Y 重新审批、零副作用", async () => {
    const h = harness(JSON.stringify(Y));

    const replayed = await replayApprovedToolCalls(h.ports, h.session);
    // 1) collaborator 把**原文**（Y）原样透传给 execute；不是 approval 里的
    //    参数，也不是台账 argsJson（诱饵 X）。
    expect(replayed).toBe(1);
    expect(h.executeSpy).toHaveBeenCalledTimes(1);
    expect(h.executeSpy.mock.calls[0]?.[1]).toEqual(h.originalCall);
    expect(h.executeSpy.mock.calls[0]?.[1].function.arguments).toBe(
      JSON.stringify(Y),
    );
    expect(h.executeSpy.mock.calls[0]?.[1].function.arguments).not.toBe(
      JSON.stringify(X),
    );
    expect(h.executeSpy.mock.calls[0]?.[2]).toBe(STEP_ID);
    expect(h.executeSpy.mock.calls[0]?.[3]).toEqual({ replayDeclared: true });

    // 2) execute 入口按真实入参 Y 重建键：查的是 key(Y)，不是 key(X)。
    expect(h.approvals.buildKey(SESSION, TOOL, Y)).toBe(h.keyY);
    expect(h.keyY).not.toBe(h.keyX);
    expect(h.findByKeySpy).toHaveBeenCalledWith(h.keyY);
    expect(h.findByKeySpy).not.toHaveBeenCalledWith(h.keyX);

    // 3) X 的授权没被 consume（仍是 granted、consumedAt 为空）。
    expect(h.consumeSpy).not.toHaveBeenCalled();
    expect(h.repo.rows.find((r) => r.approvalKey === h.keyX)).toMatchObject({
      status: "granted",
      consumedAt: null,
    });

    // 4) Y 触发新审批：NEED_APPROVAL 语义 + 为 key(Y) 落一张新单
    //    （摘要也是现算的 digest(Y)，不是旧单的 digest(X)）。
    const result = (await h.executeSpy.mock.results[0]?.value) as {
      content: string;
      needsApproval?: boolean;
    };
    expect(result.needsApproval).toBe(true);
    expect(result.content).toContain(h.keyY);
    expect(h.requestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        approvalKey: h.keyY,
        sessionId: SESSION,
        toolName: TOOL,
        argsDigest: h.digestY,
        policyFingerprint: FP,
      }),
    );
    expect(h.repo.rows.find((r) => r.approvalKey === h.keyY)).toMatchObject({
      status: "pending",
      argsDigest: h.digestY,
    });

    // 5) 绝不以 X 的授权产生副作用：执行体根本没到 invoke。
    expect(h.api.invoke).not.toHaveBeenCalled();
  });

  it("对照组：原文未篡改（仍是 X）时确实 consume(X) 并执行 X —— 证明上面的断言不是空绿", async () => {
    const h = harness(JSON.stringify(X));

    const replayed = await replayApprovedToolCalls(h.ports, h.session);

    expect(replayed).toBe(1);
    expect(h.executeSpy.mock.calls[0]?.[1].function.arguments).toBe(
      JSON.stringify(X),
    );
    expect(h.findByKeySpy).toHaveBeenCalledWith(h.keyX);
    expect(h.consumeSpy).toHaveBeenCalledWith(h.keyX, FP);
    expect(h.repo.rows.find((r) => r.approvalKey === h.keyX)?.status).toBe(
      "consumed",
    );
    expect(h.api.invoke).toHaveBeenCalledTimes(1);
    expect(h.api.invoke.mock.calls[0]?.[1]).toMatchObject(X);
  });
});
