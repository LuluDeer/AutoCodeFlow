import { ConfigService } from "@nestjs/config";

import { ToolExecutorService } from "../tool-executor.service";
import { AgentBoundaryService } from "../../boundary/agent-boundary.service";
import { computeApprovalPolicyFingerprint } from "../../runtime/agent-approvals.service";
import type { AgentSession } from "../../entities/agent-session.entity";
import { toolLedger } from "./tool-ledger.fixture";

/**
 * Wave 60 · R16 净室：**审批执行期连续复核**在执行体上的接线。
 *
 * 钉住四件事（都是实现层的行为，不能只靠纯函数测试代替）：
 *   ① 执行前复核发现被撤销 ⇒ 0 次实际执行（api.invoke 不调用），台账落 denied；
 *   ② 执行前复核发现策略指纹变化 ⇒ 同样中止、0 次执行；
 *   ③ 长执行中途被撤销 ⇒ 周期复核 abort，台账落 error（非 ok），文案含「已中止」；
 *   ④ handler 忽略 abort 仍返回成功 ⇒ 仍按中止收敛为 error（不把成功当放行）。
 */

const APP_ID = "11111111-1111-4111-8111-111111111111";
const TOOL = "update_application";
const ARGS = { applicationId: APP_ID, patch: { description: "d" } };

function makeSession(): AgentSession {
  return {
    id: "s-1",
    kind: "chat",
    scopeJson: { unrestricted: true },
  } as unknown as AgentSession;
}

function makeCall() {
  return {
    id: "call-1",
    function: { name: TOOL, arguments: JSON.stringify(ARGS) },
  };
}

function harness(opts?: {
  invoke?: (ctx: { signal: AbortSignal }) => Promise<unknown>;
}) {
  const approvalKey = `apr-s-1-${TOOL}-${JSON.stringify(ARGS)}`;
  const boundary = new AgentBoundaryService({
    get: () => undefined,
  } as unknown as ConfigService);
  const fp = computeApprovalPolicyFingerprint({
    writeRequiresApproval: false,
    dangerousRequiresApproval: true,
    allowDangerous: false,
    executableSourceGate: true,
  });
  const ledger = toolLedger();
  const api = {
    invoke: jest.fn(
      opts?.invoke
        ? (_spec: unknown, _args: unknown, ctx: { signal: AbortSignal }) =>
            opts.invoke!(ctx)
        : async () => ({ data: { ok: true }, isError: false }),
    ),
  };
  const notify = { approvalRequested: jest.fn(async () => undefined) };
  const sops = {
    getBySlug: jest.fn(async () => ({ id: "sop-1" })),
    getClarificationScopeInfo: jest.fn(async () => null),
  };
  const state: {
    row: Record<string, unknown> | null;
    onFindByKey?: (call: number) => Record<string, unknown> | null;
  } = {
    row: {
      approvalKey,
      sessionId: "s-1",
      toolName: TOOL,
      status: "granted",
      scope: "once",
      policyFingerprint: fp,
      argsDigest: null,
      expiresAt: null,
      revokedAt: null,
      modifiedArgs: null,
      decidedBy: "alice",
    },
  };
  let findCalls = 0;
  const approvals = {
    request: jest.fn(async () => undefined),
    buildKey: (sid: string, tool: string, a: unknown) =>
      `apr-${sid}-${tool}-${JSON.stringify(a ?? null)}`,
    findByKey: jest.fn(async () => {
      findCalls += 1;
      if (state.onFindByKey) return state.onFindByKey(findCalls);
      return state.row;
    }),
    findActiveSessionGrant: jest.fn(async () => null),
    consume: jest.fn(async () => true),
    explainConsumeFailure: jest.fn(async () => "not_granted"),
  };
  const svc = new ToolExecutorService(
    boundary,
    ledger.service,
    api as never,
    notify as never,
    approvals as never,
    sops as never,
  );
  return {
    svc,
    ledger,
    api,
    approvals,
    fp,
    approvalKey,
    state,
  };
}

async function flushUntil(
  cond: () => boolean,
  advance: () => Promise<void>,
): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i += 1) {
    await advance();
  }
}

describe("ToolExecutorService · 审批执行期连续复核", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("执行前复核：领取后被撤销 ⇒ 0 次实际执行，台账 denied 且写明 revoked", async () => {
    const h = harness();
    const granted = { ...(h.state.row as Record<string, unknown>) };
    h.state.onFindByKey = (n) =>
      n === 1
        ? granted
        : { ...granted, status: "revoked", revokedAt: new Date() };

    const out = await h.svc.execute(makeSession(), makeCall(), null);

    expect(h.api.invoke).not.toHaveBeenCalled();
    expect(out.content).toContain("【调用被拒绝】");
    expect(out.content).toContain("revoked");
    expect(h.ledger.rows).toMatchObject([
      { toolCallId: "call-1", status: "denied" },
    ]);
    expect(h.ledger.rows[0].errorMessage).toContain("执行前复核未通过");
    // 审批单在进入复核前已领取（与既有 consume 时序一致）
    expect(h.approvals.consume).toHaveBeenCalledTimes(1);
  });

  it("执行前复核：策略指纹在领取后发生变化 ⇒ 0 次执行（fingerprint_changed）", async () => {
    const h = harness();
    const granted = { ...(h.state.row as Record<string, unknown>) };
    h.state.onFindByKey = (n) =>
      n === 1 ? granted : { ...granted, policyFingerprint: "b".repeat(64) };

    const out = await h.svc.execute(makeSession(), makeCall(), null);

    expect(h.api.invoke).not.toHaveBeenCalled();
    expect(out.content).toContain("fingerprint_changed");
    expect(h.ledger.rows[0].status).toBe("denied");
  });

  it("执行前复核：审批单已过期 ⇒ 0 次执行（expired）", async () => {
    const h = harness();
    const granted = { ...(h.state.row as Record<string, unknown>) };
    h.state.onFindByKey = (n) =>
      n === 1
        ? granted
        : { ...granted, expiresAt: new Date(Date.now() - 1000) };

    const out = await h.svc.execute(makeSession(), makeCall(), null);

    expect(h.api.invoke).not.toHaveBeenCalled();
    expect(out.content).toContain("expired");
    expect(h.ledger.rows[0].status).toBe("denied");
  });

  it("长执行中途被撤销 ⇒ 周期复核 abort，台账落 error（非 ok）", async () => {
    jest.useFakeTimers();
    const h = harness({
      invoke: (ctx) =>
        new Promise((_resolve, reject) => {
          ctx.signal.addEventListener("abort", () =>
            reject(new Error("aborted by approval recheck")),
          );
        }),
    });
    h.svc.approvalRecheckTiming = { now: () => new Date(), intervalMs: 10 };

    const execPromise = h.svc.execute(makeSession(), makeCall(), null);
    const advance = async () => {
      await jest.advanceTimersByTimeAsync(0);
    };
    await flushUntil(() => h.api.invoke.mock.calls.length > 0, advance);
    expect(h.api.invoke).toHaveBeenCalledTimes(1);

    h.state.row = {
      ...(h.state.row as Record<string, unknown>),
      status: "revoked",
      revokedAt: new Date(),
    };
    await jest.advanceTimersByTimeAsync(10);

    const out = await execPromise;
    expect(out.content).toContain("【调用已中止】");
    expect(out.content).toContain("执行期间复核未通过");
    expect(h.ledger.rows).toMatchObject([{ status: "error" }]);
    expect(h.ledger.rows[0].errorMessage).toContain("已请求中止");
  });

  it("handler 忽略 abort 仍返回成功 ⇒ 仍按中止收敛为 error（不写 ok）", async () => {
    jest.useFakeTimers();
    let resolveInvoke: ((v: unknown) => void) | null = null;
    const h = harness({
      invoke: () =>
        new Promise((resolve) => {
          resolveInvoke = resolve;
        }),
    });
    h.svc.approvalRecheckTiming = { now: () => new Date(), intervalMs: 10 };

    const execPromise = h.svc.execute(makeSession(), makeCall(), null);
    const advance = async () => {
      await jest.advanceTimersByTimeAsync(0);
    };
    await flushUntil(() => h.api.invoke.mock.calls.length > 0, advance);

    h.state.row = {
      ...(h.state.row as Record<string, unknown>),
      status: "revoked",
      revokedAt: new Date(),
    };
    await jest.advanceTimersByTimeAsync(10);

    resolveInvoke?.({ data: { ok: true }, isError: false });
    const out = await execPromise;
    expect(out.content).toContain("【调用已中止】");
    expect(h.ledger.rows).toMatchObject([{ status: "error" }]);
    expect(h.ledger.rows.some((r) => r.status === "ok")).toBe(false);
  });

  it("对照：复核一直通过 ⇒ 正常执行并落 ok", async () => {
    const h = harness();
    const out = await h.svc.execute(makeSession(), makeCall(), null);
    expect(out.content).toContain("ok");
    expect(h.api.invoke).toHaveBeenCalledTimes(1);
    expect(h.ledger.rows).toMatchObject([{ status: "ok" }]);
  });
});
