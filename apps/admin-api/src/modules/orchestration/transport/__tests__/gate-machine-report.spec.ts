import type { ExecutionContext } from "@nestjs/common";

import { AppError } from "../../../../common/errors/app-error";
import { ErrorCode } from "../../../../common/errors/error-codes";
import { GateMachineReportGuard } from "../gate-machine-report.guard";
import {
  GATE_MACHINE_REQUIRED_SCOPE,
  GATE_REPORT_DENY,
  canMachineReportNode,
  gateMachineReporterOf,
  gateReportedBy,
  type GateMachineReporter,
} from "../gate-machine-report.util";
import { WaitEventTransportAdapter } from "../wait-event-transport.adapter";

/**
 * P4-E · `wait_event` 机器面上报的单元级验收（AGENTS §4.4 第 2 级：内存替身）。
 *
 * 覆盖本切片自己的判据，不重复 `wait-event-transport.spec.ts` 的闸门语义：
 *   · 主体归一（ApiKeyUser 只有 userId，不能被当成「无主体」而旁路）；
 *   · 租户判定矩阵（属主一致 / 不一致 / 节点无属主 fail-closed）；
 *   · 守卫四段（非 acf_ 凭据 / facade 缺席 fail-closed / facade 拒绝透传 /
 *     非 manage 档显式 403），成功路径把主体挂到 request；
 *   · adapter 的机器分支：跨租户 403 零写入、来源标识落 `result.reportedBy`、
 *     已终态同键幂等、已 escalated 409 且不改终态。
 *
 * 真实事务/约束/HTTP 面（@Public + 守卫 + API Key 查表）由
 * `test/orchestration-node-gate-machine.e2e-spec.ts` 用真 PG + 真 Nest 覆盖。
 *
 * 内存替身按语句特征分派，只实现 `deliverEvent` 真正走到的那几条 SQL 的语义
 * （与 `wait-event-transport.spec.ts` 同一套写法的精简版；两个 spec 各自持有
 * 一份，确保任一文件都能单独运行）。
 */

const NODE_RUN_ID = "55555555-5555-5555-5555-555555555555";
const RUN_ID = "66666666-6666-6666-6666-666666666666";
const NODE_ID = "77777777-7777-7777-7777-777777777777";
const ALLOCATION_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const LEASE_ID = "44444444-4444-4444-4444-444444444444";
const TRACE_ID = "trace-gate-machine-unit";

const OWNER_USER_ID = 101;
const OTHER_USER_ID = 202;

const REPORTER: GateMachineReporter = {
  kind: "machine",
  apiKeyId: 7,
  userId: OWNER_USER_ID,
  keyPrefix: "acf_test",
  scope: "manage",
};

interface FakeNode {
  id: string;
  runId: string;
  nodeId: string;
  state: string;
  attempt: number;
  checkpointSeq: number;
  budgetAllocationId: string | null;
  ownerUserId: number | null;
  inputSnapshot: Record<string, unknown>;
  slaAt: Date | null;
  startedAt: Date | null;
  result: Record<string, unknown> | null;
}

interface MachineFake {
  query: jest.Mock;
  transaction: jest.Mock;
  node: FakeNode;
  lease: { id: string; fencingToken: string } | null;
  checkpoints: Array<{
    seq: number;
    kind: string;
    cursor: Record<string, unknown>;
  }>;
  spans: Array<{ spanId: string; kind: string }>;
  writes: string[];
  reserved: string | null;
  /** 本 attempt 的 `agent_run` 行（终态检查点/agent_run 收尾的事实源）。 */
  agentRun: {
    agentRunId: string;
    employeeId: string;
    cloneId: string | null;
    sessionId: string | null;
    threadId: string | null;
    workItemId: string;
    attempt: number;
    state: string;
  };
}

interface FakeInit {
  node?: Partial<FakeNode>;
  /** 已登记的等待检查点（生产由 dispatchWaitEventNode 写，这里直接铺好）。 */
  registeredEventKey?: string | null;
  lease?: { id: string; fencingToken: string } | null;
}

function createMachineFake(init: FakeInit = {}): MachineFake {
  const registeredEventKey =
    init.registeredEventKey === undefined ? "e.done" : init.registeredEventKey;
  const fake: MachineFake = {
    node: {
      id: NODE_RUN_ID,
      runId: RUN_ID,
      nodeId: NODE_ID,
      state: "running",
      attempt: 1,
      checkpointSeq: registeredEventKey ? 1 : 0,
      budgetAllocationId: ALLOCATION_ID,
      ownerUserId: OWNER_USER_ID,
      inputSnapshot: {},
      slaAt: new Date(Date.now() + 600_000),
      startedAt: new Date(),
      result: null,
      ...(init.node ?? {}),
    },
    lease:
      init.lease === undefined
        ? { id: LEASE_ID, fencingToken: "7" }
        : init.lease,
    checkpoints: [],
    spans: [],
    writes: [],
    reserved: "4.0000",
    agentRun: {
      agentRunId: "11111111-1111-1111-1111-111111111111",
      employeeId: "88888888-8888-8888-8888-888888888888",
      cloneId: null,
      sessionId: null,
      threadId: null,
      workItemId: "99999999-9999-9999-9999-999999999999",
      attempt: 1,
      state: "running",
    },
    query: jest.fn(),
    transaction: jest.fn(),
  };
  if (registeredEventKey) {
    fake.checkpoints.push({
      seq: 1,
      kind: "await_approval",
      cursor: {
        gate: "wait_event",
        eventKey: registeredEventKey,
        approvalKey: "wait_event:" + NODE_RUN_ID + ":a1",
      },
    });
  }

  const query = jest.fn(
    async (sql: string, params: unknown[] = []): Promise<unknown> => {
      const w = sql.replace(/\s+/g, " ").trim();
      fake.writes.push(w.slice(0, 60));

      if (w.includes("pg_advisory_xact_lock")) return [{ locked: true }];
      if (w.includes("resource_lease")) {
        return fake.lease ? [{ ...fake.lease }] : [];
      }
      if (
        w.includes('FROM "orchestration_node_run"') &&
        w.includes("FOR UPDATE")
      ) {
        return [{ ...fake.node }];
      }
      if (w.includes('SELECT "result" FROM "orchestration_node_run"')) {
        return [{ result: fake.node.result }];
      }
      // 投递回执：result 的 jsonb 合并写，只在节点仍 running 时生效。
      if (
        w.includes('UPDATE "orchestration_node_run"') &&
        w.includes('jsonb_typeof("result")')
      ) {
        if (fake.node.state !== "running") return [];
        const receipt = JSON.parse(String(params[1] ?? "{}"));
        fake.node.result = { ...(fake.node.result ?? {}), ...receipt };
        return [{ id: fake.node.id }];
      }
      if (
        w.includes('FROM "orchestration_node_run"') &&
        w.includes("LIMIT 1")
      ) {
        return [{ ...fake.node }];
      }
      if (w.includes('"checkpoint_seq" = $2::int')) {
        const seq = Number(params[1]);
        if (fake.node.state !== "running" || fake.node.checkpointSeq >= seq) {
          return [];
        }
        fake.node.checkpointSeq = seq;
        return [{ checkpointSeq: seq }];
      }
      if (w.includes('SET "sla_at" = $2::timestamptz')) {
        if (fake.node.slaAt) return [];
        fake.node.slaAt = new Date(String(params[1]));
        return [{ slaAt: fake.node.slaAt }];
      }
      if (w.includes('INSERT INTO "agent_checkpoint"')) {
        const seq = Number(params[3]);
        fake.checkpoints.push({
          seq,
          kind: String(params[5]),
          cursor: JSON.parse(String(params[6] ?? "{}")),
        });
        return [{ seq }];
      }
      if (w.includes('FROM "agent_checkpoint"')) {
        const latest = [...fake.checkpoints].sort((a, b) => b.seq - a.seq)[0];
        return latest
          ? [{ kind: latest.kind, seq: latest.seq, cursor: latest.cursor }]
          : [];
      }
      if (w.includes('UPDATE "agent_run"')) {
        fake.agentRun.state = String(params[1]);
        return [{ id: fake.agentRun.agentRunId }];
      }
      if (w.includes('FROM "agent_run"')) {
        return [{ ...fake.agentRun }];
      }
      if (w.includes('FROM "orchestration_run"')) {
        return [{ traceId: TRACE_ID, state: "running" }];
      }
      if (
        w.includes('UPDATE "orchestration_node_run"') &&
        w.includes('"state" = $2')
      ) {
        if (fake.node.state !== "running") return [];
        fake.node.state = String(params[1]);
        fake.node.result = JSON.parse(String(params[2] ?? "{}"));
        fake.node.checkpointSeq = Math.max(
          fake.node.checkpointSeq,
          Number(params[3]),
        );
        return [{ checkpointSeq: fake.node.checkpointSeq }];
      }
      if (w.includes('FROM "orchestration_edge"')) return [];
      if (w.includes('UPDATE "orchestration_run"')) return [{ id: params[0] }];
      if (w.includes('SELECT "state" FROM "orchestration_node_run"')) {
        return [{ state: fake.node.state }];
      }
      if (w.includes("budget_allocation")) {
        return fake.reserved
          ? [{ id: ALLOCATION_ID, reserved: fake.reserved }]
          : [];
      }
      if (w.includes('INSERT INTO "orchestration_trace_span"')) {
        fake.spans.push({
          spanId: String(params[2]),
          kind: String(params[15]),
        });
        return [];
      }
      throw new Error("fake db: 未覆盖的 SQL → " + w.slice(0, 120));
    },
  );

  fake.query = query;
  fake.transaction = jest.fn(
    async (work: (manager: { query: typeof query }) => Promise<unknown>) =>
      work({ query }),
  ) as unknown as jest.Mock;
  return fake;
}

function makeHarness(init: FakeInit = {}) {
  const fake = createMachineFake(init);
  const budget = {
    settle: jest.fn(async () => undefined),
    release: jest.fn(async () => undefined),
  };
  const leases = { release: jest.fn(async () => undefined) };
  const completion = { failTransport: jest.fn(async () => undefined) };
  const adapter = new WaitEventTransportAdapter(
    { query: fake.query, transaction: fake.transaction } as never,
    budget as never,
    leases as never,
    completion as never,
  );
  return { fake, budget, leases, completion, adapter };
}

/**
 * 捕获本仓库的错误化异常（错误码 + 状态码一起断言）。
 *
 * 不下 `toBeInstanceOf(AppError)`：`AppError` 按状态码**改原型链**到对应的
 * Nest 内置异常（见 app-error.ts 头注），所以 `instanceof AppError` 恒为 false，
 * 稳定的判据是 `errorCode` + `getStatus()`。
 */
async function catchAppError(work: () => Promise<unknown>): Promise<AppError> {
  try {
    await work();
  } catch (err: unknown) {
    const candidate = err as AppError;
    if (typeof candidate?.errorCode !== "string") {
      throw err;
    }
    return candidate;
  }
  throw new Error("期望抛出带 errorCode 的异常，实际成功返回");
}

describe("gate-machine-report · 主体与租户判定（纯层）", () => {
  it("ApiKeyUser ⇒ 归一成机器主体（userId 走 userId，不是 user.id）", () => {
    const reporter = gateMachineReporterOf({
      type: "apiKey",
      userId: OWNER_USER_ID,
      keyPrefix: "acf_9f3c",
      apiKeyId: 42,
      scope: "manage",
    } as never);

    expect(reporter).toEqual({
      kind: "machine",
      apiKeyId: 42,
      userId: OWNER_USER_ID,
      keyPrefix: "acf_9f3c",
      scope: "manage",
    });
  });

  it("JWT 主体 / 无主体 / 非法 id ⇒ null（机器面不借 JWT 的 role）", () => {
    expect(
      gateMachineReporterOf({
        id: 1,
        username: "admin",
        role: "admin",
      } as never),
    ).toBeNull();
    expect(gateMachineReporterOf(null)).toBeNull();
    expect(gateMachineReporterOf(undefined)).toBeNull();
    expect(
      gateMachineReporterOf({
        type: "apiKey",
        userId: Number.NaN,
        apiKeyId: 3,
        keyPrefix: "acf_x",
        scope: "manage",
      } as never),
    ).toBeNull();
  });

  it("属主一致 ⇒ 放行；不一致 ⇒ notOwner；节点无属主 ⇒ ownerMissing（fail-closed）", () => {
    expect(canMachineReportNode(REPORTER, OWNER_USER_ID)).toEqual({
      allowed: true,
    });
    expect(canMachineReportNode(REPORTER, OTHER_USER_ID)).toEqual({
      allowed: false,
      reason: GATE_REPORT_DENY.notOwner,
    });
    expect(canMachineReportNode(REPORTER, null)).toEqual({
      allowed: false,
      reason: GATE_REPORT_DENY.ownerMissing,
    });
    // 字符串形态的 owner（PG 大整型/数值列）也必须对齐，不能被 "101" !== 101 判死。
    expect(canMachineReportNode(REPORTER, "101" as never)).toEqual({
      allowed: true,
    });
  });

  it("来源标识形如 api-key:<prefix>#<id>；无主体 ⇒ null（人工面形状不变）", () => {
    expect(gateReportedBy(REPORTER)).toBe("api-key:acf_test#7");
    expect(gateReportedBy(null)).toBeNull();
    expect(gateReportedBy(undefined)).toBeNull();
  });
});

describe("GateMachineReportGuard · 四段判定", () => {
  interface CtxReq {
    headers?: Record<string, string>;
    method?: string;
    path?: string;
    user?: unknown;
    gateMachine?: GateMachineReporter;
  }

  function makeCtx(req: CtxReq): ExecutionContext {
    const request = {
      method: "POST",
      path: "/api/orchestration-node-gates/machine/" + NODE_RUN_ID + "/event",
      ...req,
    };
    return {
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
  }

  function bearer(credential: string): CtxReq {
    return { headers: { authorization: "Bearer " + credential } };
  }

  /** 既有的认证分支：认证成功时写 req.user（与 ApiKeyAuth 同一副作用）。 */
  function facadeThat(
    user: Record<string, unknown> | null,
    thrown?: AppError,
  ): { authenticate: jest.Mock } {
    return {
      authenticate: jest.fn(async (ctx: ExecutionContext) => {
        if (thrown) throw thrown;
        (ctx.switchToHttp().getRequest() as { user?: unknown }).user = user;
        return true;
      }),
    };
  }

  it("合法凭据（manage 档）⇒ 放行并把机器主体挂到 request", async () => {
    const req: CtxReq = bearer("acf_valid");
    const ctx = makeCtx(req);
    const facade = facadeThat({
      type: "apiKey",
      userId: OWNER_USER_ID,
      keyPrefix: "acf_vali",
      apiKeyId: 9,
      scope: GATE_MACHINE_REQUIRED_SCOPE,
    });
    const guard = new GateMachineReportGuard(facade as never);

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(facade.authenticate).toHaveBeenCalledWith(ctx, "acf_valid");
    const request = ctx.switchToHttp().getRequest<CtxReq>();
    expect(request.gateMachine).toMatchObject({
      kind: "machine",
      userId: OWNER_USER_ID,
      apiKeyId: 9,
    });
  });

  it("非 acf_ 凭据（JWT / 空）⇒ 401 API_KEY_INVALID，且不落到 facade", async () => {
    const facade = facadeThat(null);
    const guard = new GateMachineReportGuard(facade as never);

    const jwt = await catchAppError(() =>
      guard.canActivate(makeCtx(bearer("eyJhbGciOi.payload.sig"))),
    );
    expect(jwt.errorCode).toBe("API_KEY_INVALID");
    expect(jwt.getStatus()).toBe(401);

    const missing = await catchAppError(() => guard.canActivate(makeCtx({})));
    expect(missing.errorCode).toBe("API_KEY_INVALID");
    expect(facade.authenticate).not.toHaveBeenCalled();
  });

  it("facade 未装配（旧测试模块）⇒ fail-closed 401，不猜", async () => {
    const guard = new GateMachineReportGuard(undefined);
    const err = await catchAppError(() =>
      guard.canActivate(makeCtx(bearer("acf_valid"))),
    );
    expect(err.errorCode).toBe("API_KEY_INVALID");
    expect(err.getStatus()).toBe(401);
  });

  it("facade 的拒绝原样透传（scope 不足 403 / 吊销过期 401）", async () => {
    const denied = new AppError("API_KEY_SCOPE_DENIED", {
      reason: "当前 API Key scope 为 readonly（只读）",
    });
    const guardDenied = new GateMachineReportGuard(
      facadeThat(null, denied) as never,
    );
    const errDenied = await catchAppError(() =>
      guardDenied.canActivate(makeCtx(bearer("acf_readonly"))),
    );
    expect(errDenied.errorCode).toBe("API_KEY_SCOPE_DENIED");
    expect(errDenied.getStatus()).toBe(403);
  });

  it("scope 非 manage ⇒ 显式 403（不靠矩阵碰巧放行）", async () => {
    // 模拟「认证层放行但档位不是 manage」：守卫自己的闸必须兜住。
    const guard = new GateMachineReportGuard(
      facadeThat({
        type: "apiKey",
        userId: OWNER_USER_ID,
        keyPrefix: "acf_trig",
        apiKeyId: 11,
        scope: "trigger",
      }) as never,
    );
    const err = await catchAppError(() =>
      guard.canActivate(makeCtx(bearer("acf_trigger"))),
    );
    expect(err.errorCode).toBe("API_KEY_SCOPE_DENIED");
    expect(err.getStatus()).toBe(403);
  });

  it("认证层放行但 req.user 不是 ApiKeyUser ⇒ 401（不把 JWT 洗成机器面）", async () => {
    const guard = new GateMachineReportGuard(
      facadeThat({ id: 1, username: "admin", role: "admin" }) as never,
    );
    const err = await catchAppError(() =>
      guard.canActivate(makeCtx(bearer("acf_weird"))),
    );
    expect(err.errorCode).toBe("API_KEY_INVALID");
  });
});

describe("WaitEventTransportAdapter · 机器面分支", () => {
  it("属主一致 ⇒ succeeded，载荷与来源标识一起落 result/cursor", async () => {
    const { adapter, fake, budget, leases } = makeHarness();

    const result = await adapter.deliverEvent({
      nodeRunId: NODE_RUN_ID,
      eventKey: "e.done",
      payload: { mergeCommit: "abc123" },
      reporter: REPORTER,
    });

    expect(result).toMatchObject({
      action: "succeeded",
      nodeState: "succeeded",
      // 等待型节点：无会话用量事实 ⇒ 0 用量结算、整笔预留归还（裁决 3 口径）。
      budgetOp: "release",
      leaseReleased: true,
    });
    expect(fake.node.state).toBe("succeeded");
    expect(fake.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE "orchestration_run"'),
      [RUN_ID, "succeeded", "running", null],
    );
    expect(fake.node.result).toMatchObject({
      gate: "wait_event",
      eventKey: "e.done",
      eventPayload: { mergeCommit: "abc123" },
      reportedBy: "api-key:acf_test#7",
    });
    const finalCheckpoint = [...fake.checkpoints].sort(
      (a, b) => b.seq - a.seq,
    )[0];
    expect(finalCheckpoint.cursor).toMatchObject({
      reportedBy: "api-key:acf_test#7",
    });
    expect(budget.settle).not.toHaveBeenCalled();
    expect(budget.release).toHaveBeenCalledTimes(1);
    expect(leases.release).toHaveBeenCalledTimes(1);
  });

  it("跨租户 ⇒ 403 且零写入（节点状态与 result 都不动）", async () => {
    const { adapter, fake, budget, leases } = makeHarness();

    const err = await catchAppError(() =>
      adapter.deliverEvent({
        nodeRunId: NODE_RUN_ID,
        eventKey: "e.done",
        payload: { forged: true },
        reporter: { ...REPORTER, userId: OTHER_USER_ID },
      }),
    );

    expect(err.errorCode).toBe(ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED);
    expect(err.getStatus()).toBe(403);
    expect(fake.node.state).toBe("running");
    expect(fake.node.result).toBeNull();
    // 只发生了「读节点」这一次 SQL：没有回执、没有终态写、没有预算/租约动作。
    expect(fake.writes).toHaveLength(1);
    expect(budget.settle).not.toHaveBeenCalled();
    expect(leases.release).not.toHaveBeenCalled();
  });

  it("节点无属主（org 级 run）⇒ 403 零写入（机器凭据没有可对齐的租户）", async () => {
    const { adapter, fake } = makeHarness({ node: { ownerUserId: null } });

    const err = await catchAppError(() =>
      adapter.deliverEvent({
        nodeRunId: NODE_RUN_ID,
        eventKey: "e.done",
        reporter: REPORTER,
      }),
    );

    expect(err.errorCode).toBe(ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED);
    expect(err.getStatus()).toBe(403);
    expect(fake.node.state).toBe("running");
    expect(fake.writes).toHaveLength(1);
  });

  it("重复同键上报 ⇒ 幂等（不二次结算、不改终态）", async () => {
    const { adapter, fake, budget } = makeHarness();

    await adapter.deliverEvent({
      nodeRunId: NODE_RUN_ID,
      eventKey: "e.done",
      payload: { mergeCommit: "abc123" },
      reporter: REPORTER,
    });
    const checkpointsAfterFirst = fake.checkpoints.length;
    const spansAfterFirst = fake.spans.length;

    const replay = await adapter.deliverEvent({
      nodeRunId: NODE_RUN_ID,
      eventKey: "e.done",
      payload: { mergeCommit: "abc123" },
      reporter: REPORTER,
    });

    expect(replay).toMatchObject({
      action: "idempotent_terminal",
      nodeState: "succeeded",
      budgetOp: null,
      leaseReleased: false,
    });
    expect(budget.release).toHaveBeenCalledTimes(1);
    // 零写入：幂等重放不新增检查点/span，也不改已终态。
    expect(fake.checkpoints).toHaveLength(checkpointsAfterFirst);
    expect(fake.spans).toHaveLength(spansAfterFirst);
    expect(fake.node.state).toBe("succeeded");
  });

  it("已 escalated ⇒ 409 且终态不变（迟到事件不放行）", async () => {
    const { adapter, fake } = makeHarness({
      node: { state: "escalated", result: null },
    });

    const err = await catchAppError(() =>
      adapter.deliverEvent({
        nodeRunId: NODE_RUN_ID,
        eventKey: "e.done",
        reporter: REPORTER,
      }),
    );

    expect(err.errorCode).toBe(ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED);
    expect(err.getStatus()).toBe(409);
    expect(fake.node.state).toBe("escalated");
    expect(fake.node.result).toBeNull();
  });

  it("人工面（不传 reporter）⇒ result 里不出现 reportedBy（既有形状不变）", async () => {
    const { adapter, fake } = makeHarness();

    await adapter.deliverEvent({ nodeRunId: NODE_RUN_ID, eventKey: "e.done" });

    expect(fake.node.state).toBe("succeeded");
    expect(fake.node.result).not.toHaveProperty("reportedBy");
  });
});
