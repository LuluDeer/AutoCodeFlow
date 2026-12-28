import { ErrorCode } from "../../../../common/errors/error-codes";
import { OrchestrationInterventionService } from "../orchestration-intervention.service";

const RUN = "11111111-1111-4111-8111-111111111111";
const NODE = "22222222-2222-4222-8222-222222222222";
const EMP = "33333333-3333-4333-8333-333333333333";

function harness(over: Record<string, unknown> = {}) {
  const state = {
    node: {
      id: NODE,
      run_id: RUN,
      node_id: "44444444-4444-4444-8444-444444444444",
      state: "running",
      attempt: 1,
      assigned_employee_id: EMP,
      assigned_clone_id: null,
      owner_user_id: 991,
      dedupe_key: "d1",
    },
    run: { id: RUN, trace_id: "t1", state: "running" },
    binding: {
      employee_id: EMP,
      clone_id: null,
      owner_user_id: 991,
      grant_snapshot: {},
      policy_version: "p4b-1",
      manager_employee_id: null,
      human_owner_user_id: 991,
    },
    duplicate: [] as unknown[],
    // active 租约（未过期）才强制 expectedFencingToken，故显式给未来 expires_at。
    lease: [
      {
        id: "lease-1",
        fencing_token: "7",
        expires_at: "2099-01-01T00:00:00.000Z",
      },
    ] as Array<Record<string, unknown>>,
    managerChain: [] as unknown[],
    employees: [] as unknown[],
    // P1-1：`orchestration_node.max_attempts` 与人工重跑行数（缺省回落 1 / 0）。
    nodeRows: [] as unknown[],
    humanRetryRows: [] as unknown[],
    stateRows: [{ id: NODE }] as unknown[],
    writes: [] as string[],
    ...over,
  } as any;

  const fakeDs = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (/FROM "orchestration_node_run" WHERE/.test(sql)) return [state.node];
      if (/FROM "orchestration_node" WHERE/.test(sql)) return state.nodeRows;
      if (/count\(\*\)::int AS "count"/.test(sql)) return state.humanRetryRows;
      if (/FROM "orchestration_run"/.test(sql)) return [state.run];
      if (/FROM "budget_allocation"/.test(sql)) return state.reserved;
      if (/FROM "employee_node"/.test(sql)) return [state.binding];
      if (/FROM "orchestration_intervention"/.test(sql)) return state.duplicate;
      if (/WITH RECURSIVE "chain"/.test(sql)) return state.managerChain;
      if (/FROM "employee" WHERE/.test(sql)) {
        const id = String(params?.[0]);
        return (state.employees as Array<{ id: string }>).filter(
          (e) => e.id === id,
        );
      }
      if (/FROM "resource_lease"/.test(sql)) return state.lease;
      return [];
    }),
    transaction: jest.fn(async (fn: (manager: unknown) => Promise<unknown>) =>
      fn({
        query: jest.fn(async (sql: string) => {
          state.writes.push(sql);
          if (/UPDATE "orchestration_node_run"/.test(sql))
            return state.stateRows;
          if (/FROM "orchestration_run"/.test(sql)) return [state.run];
          if (/FROM "orchestration_node_run"/.test(sql)) return [state.node];
          if (/FROM "budget_allocation"/.test(sql)) return state.lockedReserved;
          return [];
        }),
      }),
    ),
  };
  const leases = {
    acquire: jest.fn(async () => ({ id: "lease-2", fencingToken: 8 })),
    release: jest.fn(async () => undefined),
  };
  const budget = { release: jest.fn(async () => ({})) };
  return {
    service: new OrchestrationInterventionService(
      fakeDs as any,
      leases as any,
      budget as any,
    ),
    state,
    fakeDs,
    leases,
    budget,
  };
}

const admin = { userId: 1, role: "admin", employeeId: EMP };
const stranger = { userId: 999, role: "user", employeeId: null };

describe("P4-B 人工干预 service（单测/内存替身）", () => {
  it("无权主体：403 ORCH_INTERVENTION_UNAUTHORIZED，零事务", async () => {
    const { service, fakeDs } = harness();
    await expect(
      service.takeover({
        runId: RUN,
        nodeRunId: NODE,
        reason: "r",
        idempotencyKey: "k",
        actor: stranger,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED,
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });

  it("重复幂等键：409 原行回传，零事务", async () => {
    const { service, fakeDs } = harness({
      duplicate: [{ id: "old", idempotency_key: "k", action: "takeover" }],
    });
    await expect(
      service.takeover({
        runId: RUN,
        nodeRunId: NODE,
        reason: "r",
        idempotencyKey: "k",
        actor: admin,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED,
      params: expect.objectContaining({ interventionId: "old" }),
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
  });

  it("fencing：错误 token 拒绝接管，正确 token 换发新租约并写干预", async () => {
    const { service, state, leases } = harness();
    const base = {
      runId: RUN,
      nodeRunId: NODE,
      reason: "r",
      idempotencyKey: "ok",
      actor: admin,
    };
    await expect(
      service.takeover({ ...base, expectedFencingToken: "8" }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.RESOURCE_LEASE_FENCED,
    });
    expect(leases.release).not.toHaveBeenCalled();
    const handle = await service.takeover({
      ...base,
      expectedFencingToken: "7",
    });
    expect(handle).toMatchObject({
      action: "takeover",
      afterState: "taken_over",
      fencingToken: "8",
    });
    expect(leases.release).toHaveBeenCalledWith("lease-1", "7");
    expect(leases.acquire).toHaveBeenCalledWith(
      `node:${NODE}`,
      NODE,
      300,
      "exclusive",
    );
    expect(
      state.writes.some((sql: string) => sql.includes("'taken_over'")),
    ).toBe(true);
  });

  it("pause 释放该节点租约（不换发）、不触碰 result；retry 才动 attempt", async () => {
    const { service, state, leases } = harness();
    const base = {
      runId: RUN,
      nodeRunId: NODE,
      reason: "r",
      idempotencyKey: "pause",
      actor: admin,
    };
    const paused = await service.pause(base);
    expect(paused).toMatchObject({
      action: "pause",
      afterState: "blocked",
      releasedLeaseIds: ["lease-1"],
      pausedNodeRunIds: [NODE],
    });
    // 暂停 = 释放租约（旧 holder 随即被 fencing），不换发新 token。
    expect(leases.release).toHaveBeenCalledWith("lease-1", "7");
    expect(leases.acquire).not.toHaveBeenCalled();
    expect(
      state.writes.some((sql: string) =>
        sql.includes('"sla_at" = $2::timestamptz'),
      ),
    ).toBe(true);
    expect(state.writes.some((sql: string) => sql.includes('"result"'))).toBe(
      false,
    );

    state.node.state = "succeeded";
    state.stateRows = [];
    await expect(
      service.retry({
        ...base,
        idempotencyKey: "retry",
        expectedFencingToken: "7",
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
    });
    expect(leases.acquire).not.toHaveBeenCalled();
    expect(leases.release).toHaveBeenCalledTimes(1);

    // 同一尝试写入失败才需补偿已换发的租约。
    state.node.state = "failed";
    await expect(
      service.retry({
        ...base,
        idempotencyKey: "failed-retry",
        expectedFencingToken: "7",
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
    });
    expect(leases.release).toHaveBeenCalledWith("lease-2", "8");
  });

  it("重开失败图须绑定预算；租约换发途中预留清零，复核失败要补偿租约", async () => {
    const { state, service, leases, fakeDs } = harness({
      reserved: [{ id: "allocation" }],
      lockedReserved: [],
    });
    state.run.state = "failed";
    state.node.state = "failed";
    const input = {
      runId: RUN,
      nodeRunId: NODE,
      reason: "重试失败图",
      idempotencyKey: "retry",
      expectedFencingToken: "7",
      actor: admin,
    };
    await expect(service.retry(input)).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_BUDGET_REQUIRED,
      params: { nodeRunId: NODE },
    });
    expect(fakeDs.transaction).not.toHaveBeenCalled();
    expect(leases.acquire).not.toHaveBeenCalled();
    expect(leases.release).not.toHaveBeenCalled();

    state.node.budget_allocation_id = "allocation";
    await expect(service.retry(input)).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_BUDGET_REQUIRED,
      params: { nodeRunId: NODE, budgetAllocationId: "allocation" },
    });
    expect(leases.release).toHaveBeenCalledWith("lease-2", "8");
    expect(state.writes.at(-1)).toContain("FOR SHARE");
  });

  it("owner 可 pause；manager 可 takeover（三档授权矩阵）", async () => {
    const owner = harness();
    await expect(
      owner.service.pause({
        runId: RUN,
        nodeRunId: NODE,
        reason: "owner 暂停",
        idempotencyKey: "owner-pause",
        actor: { userId: 991, role: "user", employeeId: null },
      }),
    ).resolves.toMatchObject({ action: "pause", afterState: "blocked" });

    const manager = harness({
      binding: {
        employee_id: EMP,
        clone_id: null,
        owner_user_id: 991,
        grant_snapshot: {},
        policy_version: "p4b-1",
        manager_employee_id: "mgr-1",
        human_owner_user_id: 991,
      },
    });
    await expect(
      manager.service.takeover({
        runId: RUN,
        nodeRunId: NODE,
        reason: "manager 接管",
        idempotencyKey: "mgr-takeover",
        expectedFencingToken: "7",
        actor: { userId: 42, role: "user", employeeId: "mgr-1" },
      }),
    ).resolves.toMatchObject({ action: "takeover", afterState: "taken_over" });
  });

  it("reassign 跨级提权：409 ORCH_NODE_NOT_RUNNABLE", async () => {
    const { service } = harness({
      binding: {
        employee_id: EMP,
        clone_id: null,
        owner_user_id: 991,
        grant_snapshot: {},
        policy_version: "p4b-1",
        manager_employee_id: "mgr-1",
        human_owner_user_id: 991,
      },
      employees: [
        { id: "mgr-1", grade: "L1", manager_id: null },
        {
          id: "99999999-9999-4999-8999-999999999999",
          grade: "L2",
          manager_id: null,
        },
      ],
    });
    await expect(
      service.reassign({
        runId: RUN,
        nodeRunId: NODE,
        reason: "越权改派",
        idempotencyKey: "escalate",
        toEmployeeId: "99999999-9999-4999-8999-999999999999",
        actor: { userId: 42, role: "user", employeeId: "mgr-1" },
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
      params: expect.objectContaining({ reason: "reassign_escalation" }),
    });
  });

  describe("P1-1 重跑记账接线", () => {
    /** 人工配额（= max_attempts）已用完：attempt 里已经有 1 次是人点的。 */
    function overQuota(over: Record<string, unknown> = {}) {
      return harness({
        nodeRows: [{ max_attempts: 1 }],
        humanRetryRows: [{ count: 1 }],
        node: {
          id: NODE,
          run_id: RUN,
          node_id: "44444444-4444-4444-8444-444444444444",
          state: "failed",
          attempt: 2,
          assigned_employee_id: EMP,
          assigned_clone_id: null,
          owner_user_id: 991,
          dedupe_key: "d1",
        },
        ...over,
      });
    }

    const retryInput = {
      runId: RUN,
      nodeRunId: NODE,
      reason: "人工重跑",
      idempotencyKey: "retry-plan",
      expectedFencingToken: "7",
      actor: admin,
    };

    it("超出人工配额且没带 rationale：409 + 稳定理由，零事务、不换发租约", async () => {
      const { service, fakeDs, leases } = overQuota();
      await expect(service.retry(retryInput)).rejects.toMatchObject({
        errorCode: ErrorCode.ORCH_NODE_NOT_RUNNABLE,
        params: expect.objectContaining({
          reason: "human_retry_rationale_required",
          attempt: 2,
          maxAttempts: 1,
          humanRetries: 1,
        }),
      });
      // 被拒时不得有任何副作用：租约不换发、事务不开启。
      expect(leases.acquire).not.toHaveBeenCalled();
      expect(fakeDs.transaction).not.toHaveBeenCalled();
    });

    it("超出人工配额但带 rationale：放行，并把两个计数分开回传", async () => {
      const { service, leases } = overQuota();
      await expect(
        service.retry({
          ...retryInput,
          rationale: "上游 503 已排查，确认不是配置问题",
        }),
      ).resolves.toMatchObject({
        action: "retry",
        afterState: "created",
        // 执行序号 2 → 3，其中人工重跑次数 1 → 2、自动 attempt 计数不变（1）。
        attempt: 3,
        retry: {
          humanRetries: 2,
          autoAttempts: 1,
          maxAttempts: 1,
          reason: "allowed_with_rationale",
          requiresRationale: true,
          delayMs: 0,
          autoExhausted: true,
        },
      });
      // 人工重跑保持立即生效（不借自动路径的退避），但租约仍照既有口径换发。
      expect(leases.acquire).toHaveBeenCalledTimes(1);
    });

    it("配额内的人工重跑不要求理由，且不因自动额度见底被拦", async () => {
      const { service } = harness({
        nodeRows: [{ max_attempts: 2 }],
        node: {
          id: NODE,
          run_id: RUN,
          node_id: "44444444-4444-4444-8444-444444444444",
          state: "failed",
          attempt: 2,
          assigned_employee_id: EMP,
          assigned_clone_id: null,
          owner_user_id: 991,
          dedupe_key: "d1",
        },
      });
      await expect(
        service.retry({ ...retryInput, idempotencyKey: "retry-in-quota" }),
      ).resolves.toMatchObject({
        attempt: 3,
        retry: {
          humanRetries: 1,
          autoAttempts: 2,
          maxAttempts: 2,
          reason: "allowed",
          requiresRationale: false,
          autoExhausted: true,
        },
      });
    });
  });
});
