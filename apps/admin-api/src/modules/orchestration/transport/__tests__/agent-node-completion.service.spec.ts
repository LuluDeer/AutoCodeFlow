import { ErrorCode } from "../../../../common/errors/error-codes";
import { AgentNodeCompletionService } from "../agent-node-completion.service";
import { createFakeDb, type FakeDbInit } from "./transport-fake-db.helper";

/**
 * P4-D 完成回写单测（AGENTS §4.4 第 2 级：内存替身）。
 *
 * 只钉本切片自己的判据：会话状态 → 终态映射、赢家条件写（0 行 = 让位）、
 * fencing token 的三条拒绝路径、`await_approval` 保持 running 且同单幂等、
 * 预算/租约只在赢家路径各执行一次。真 PG 的约束与并发由
 * `test/orchestration-transport.e2e-spec.ts` 覆盖。
 */
function makeHarness(init: FakeDbInit = {}) {
  const db = createFakeDb(init);
  const budget = {
    settle: jest.fn(async () => undefined),
    release: jest.fn(async () => undefined),
  };
  const leases = {
    renew: jest.fn(async () => undefined),
    release: jest.fn(async () => undefined),
  };
  const service = new AgentNodeCompletionService(
    db.dataSource as never,
    budget as never,
    leases as never,
  );
  return { db, budget, leases, service };
}

function nodeRunStateWrites(db: { writes: string[] }): number {
  return db.writes.filter(
    (sql) =>
      sql.startsWith('UPDATE "orchestration_node_run"') &&
      sql.includes('SET "state" = $2'),
  ).length;
}

describe("AgentNodeCompletionService", () => {
  describe("reconcile · 会话终态收敛", () => {
    it("会话 succeeded ⇒ node_run / agent_run 双写 succeeded，写 node_done 检查点与 node.end span", async () => {
      const { db, budget, leases, service } = makeHarness({
        session: { status: "succeeded", resultJson: { conclusion: "done" } },
      });

      const result = await service.reconcile({
        agentRunId: db.agentRun!.id,
        reason: "hook",
      });

      expect(result).toMatchObject({
        action: "succeeded",
        nodeState: "succeeded",
        won: true,
        budgetOp: "settle",
        leaseReleased: true,
      });
      expect(db.nodeRun.state).toBe("succeeded");
      expect(db.agentRun!.state).toBe("succeeded");
      expect(db.checkpoints).toHaveLength(1);
      expect(db.checkpoints[0]).toMatchObject({
        seq: 1,
        kind: "node_done",
        token: "7",
      });
      // 单节点 run 收尾：node.end 之后 graph.end 一并补写（同一事务）。
      expect(db.spans.map((span) => span.kind)).toEqual([
        "node.end",
        "graph.end",
      ]);
      // 满额结算（reserved 全额，快照里没有 fork 切片）。
      // W39-6：归因下沉到节点——第三参不传 manager，第四参声明 scope=node_run，
      // 事件的 scope_id 因此是 nodeRun 而不是分配层级（否则成本永远到不了节点）。
      expect(budget.settle).toHaveBeenCalledWith(
        db.nodeRun.budgetAllocationId,
        "5.0000",
        undefined,
        {
          scope: "node_run",
          nodeRunId: "55555555-5555-5555-5555-555555555555",
        },
      );
      expect(budget.release).not.toHaveBeenCalled();
      expect(leases.release).toHaveBeenCalledWith(db.lease!.id, "7");
    });

    it("会话 failed ⇒ failed + AGENT_SESSION_FAILED + 预算退回预留", async () => {
      const { db, budget, service } = makeHarness({
        session: { status: "failed", errorMessage: "模型超时" },
      });

      const result = await service.reconcile({
        agentRunId: db.agentRun!.id,
        reason: "hook",
      });

      expect(result).toMatchObject({
        action: "failed",
        nodeState: "failed",
        budgetOp: "release",
      });
      expect(db.agentRun!.state).toBe("failed");
      expect(db.checkpoints[0].kind).toBe("node_failed");
      expect(budget.release).toHaveBeenCalledWith(
        db.nodeRun.budgetAllocationId,
        "5.0000",
        expect.anything(),
      );
      expect(budget.settle).not.toHaveBeenCalled();
    });

    it("budget_exceeded / aborted 也落 failed，但 error_code 保留归因", async () => {
      for (const [status, code] of [
        ["budget_exceeded", "AGENT_BUDGET_EXCEEDED"],
        ["aborted", "AGENT_SESSION_ABORTED"],
      ] as const) {
        const { db, service } = makeHarness({ session: { status } });
        const result = await service.reconcile({
          agentRunId: db.agentRun!.id,
          reason: "hook",
        });
        expect(result.action).toBe("failed");
        const written = db.writes.find((sql) =>
          sql.startsWith('UPDATE "agent_run"'),
        );
        expect(written).toBeDefined();
        expect(db.nodeRun.state).toBe("failed");
        // error_code 由 SQL 参数承载：$4 是第四个绑定值
        const agentRunWrite = db.dataSource.query.mock.calls.find((call) =>
          String(call[0])
            .replace(/\s+/g, " ")
            .trim()
            .startsWith('UPDATE "agent_run"'),
        );
        expect(agentRunWrite?.[1]?.[3]).toBe(code);
      }
    });

    it("会话仍 running ⇒ 零写入（node 保持 running）", async () => {
      const { db, budget, leases, service } = makeHarness({
        session: { status: "running" },
      });

      const result = await service.reconcile({
        agentRunId: db.agentRun!.id,
        reason: "hook",
      });

      expect(result).toMatchObject({
        action: "noop_session_running",
        won: false,
      });
      expect(nodeRunStateWrites(db)).toBe(0);
      expect(db.checkpoints).toHaveLength(0);
      expect(db.spans).toHaveLength(0);
      expect(budget.settle).not.toHaveBeenCalled();
      expect(leases.release).not.toHaveBeenCalled();
    });

    it("会话行消失 ⇒ fail-closed 收敛 failed（TRANSPORT_SETUP_FAILED）", async () => {
      const { db, service } = makeHarness({ session: null });

      const result = await service.reconcile({
        agentRunId: db.agentRun!.id,
        reason: "hook",
      });

      expect(result).toMatchObject({ action: "failed", nodeState: "failed" });
      expect(db.nodeRun.state).toBe("failed");
    });

    it("agent_run 不存在 ⇒ noop_not_bound，零写入", async () => {
      const { db, service } = makeHarness({ agentRun: null });
      const result = await service.reconcile({
        agentRunId: "11111111-1111-1111-1111-111111111111",
        reason: "hook",
      });
      expect(result.action).toBe("noop_not_bound");
      expect(nodeRunStateWrites(db)).toBe(0);
    });
  });

  describe("reconcile · 赢家判据（0 行 = 让位）", () => {
    it("节点已 succeeded ⇒ idempotent_terminal，不动预算/租约/检查点", async () => {
      const { db, budget, leases, service } = makeHarness({
        nodeRun: { state: "succeeded", checkpointSeq: 3 },
        session: { status: "succeeded" },
      });

      const result = await service.reconcile({
        agentRunId: db.agentRun!.id,
        reason: "hook",
      });

      expect(result).toMatchObject({
        action: "idempotent_terminal",
        won: false,
        checkpointSeq: null,
      });
      expect(db.checkpoints).toHaveLength(0);
      expect(db.spans).toHaveLength(0);
      expect(budget.settle).not.toHaveBeenCalled();
      expect(leases.release).not.toHaveBeenCalled();
    });

    it("节点被人工 pause 成 blocked ⇒ 一格不动（不推翻干预）", async () => {
      const { db, service } = makeHarness({
        nodeRun: { state: "blocked" },
        session: { status: "succeeded" },
      });

      const result = await service.reconcile({
        agentRunId: db.agentRun!.id,
        reason: "hook",
      });

      expect(result.won).toBe(false);
      expect(db.nodeRun.state).toBe("blocked");
      // 连条件写都不执行：不是 running 的节点在事务里就被挡回去了。
      expect(nodeRunStateWrites(db)).toBe(0);
      expect(db.checkpoints).toHaveLength(0);
    });

    it("同一会话的第二次 reconcile ⇒ 幂等（不再写检查点）", async () => {
      const { db, service } = makeHarness({
        session: { status: "succeeded" },
      });

      const first = await service.reconcile({
        agentRunId: db.agentRun!.id,
        reason: "hook",
      });
      const second = await service.reconcile({
        agentRunId: db.agentRun!.id,
        reason: "reconciler",
      });

      expect(first.won).toBe(true);
      expect(second).toMatchObject({
        won: false,
        action: "idempotent_terminal",
      });
      expect(db.checkpoints).toHaveLength(1);
      expect(db.spans).toHaveLength(2);
    });
  });

  describe("reconcile · fencing", () => {
    it("显式 token 与 active 租约不一致 ⇒ ORCH_CHECKPOINT_FENCED 且零写入", async () => {
      const { db, service } = makeHarness({ session: { status: "succeeded" } });

      await expect(
        service.reconcile({
          agentRunId: db.agentRun!.id,
          reason: "http",
          fencingToken: "6",
        }),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.ORCH_CHECKPOINT_FENCED,
      });
      expect(nodeRunStateWrites(db)).toBe(0);
      expect(db.nodeRun.state).toBe("running");
    });

    it("没有 active 租约 ⇒ lease_missing 拒绝（不按「无 token 就放行」）", async () => {
      const { db, service } = makeHarness({
        lease: null,
        session: { status: "succeeded" },
      });

      await expect(
        service.reconcile({ agentRunId: db.agentRun!.id, reason: "hook" }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.ORCH_CHECKPOINT_FENCED });
      expect(nodeRunStateWrites(db)).toBe(0);
    });

    it("显式 token 与租约一致 ⇒ 放行", async () => {
      const { db, service } = makeHarness({
        lease: { fencingToken: "9007199254740993" },
        session: { status: "succeeded" },
      });

      const result = await service.reconcile({
        agentRunId: db.agentRun!.id,
        reason: "http",
        fencingToken: 9007199254740993n,
      });
      expect(result.won).toBe(true);
    });
  });

  describe("reconcile · 审批等待", () => {
    it("waiting_input + 审批单 ⇒ 写 await_approval 且保持 running", async () => {
      const { db, budget, leases, service } = makeHarness({
        session: { status: "waiting_input", waitingFor: "等待审批:ap-1" },
        lastEventSeq: 12,
      });

      const result = await service.reconcile({
        agentRunId: db.agentRun!.id,
        reason: "hook",
      });

      expect(result).toMatchObject({
        action: "await_approval",
        nodeState: "running",
        won: true,
        checkpointSeq: 1,
        budgetOp: null,
      });
      expect(db.nodeRun.state).toBe("running");
      expect(db.nodeRun.checkpointSeq).toBe(1);
      expect(db.checkpoints[0]).toMatchObject({
        kind: "await_approval",
        seq: 1,
      });
      expect(db.spans).toHaveLength(0);
      expect(budget.settle).not.toHaveBeenCalled();
      expect(leases.release).not.toHaveBeenCalled();
    });

    it("同一张审批单重复 markWaiting ⇒ 不推进 seq（幂等）", async () => {
      const { db, service } = makeHarness({
        session: { status: "waiting_input", waitingFor: "等待审批:ap-1" },
      });

      await service.reconcile({ agentRunId: db.agentRun!.id, reason: "hook" });
      const again = await service.reconcile({
        agentRunId: db.agentRun!.id,
        reason: "hook",
      });

      expect(again).toMatchObject({ action: "await_approval", won: false });
      expect(db.checkpoints).toHaveLength(1);
      expect(db.nodeRun.checkpointSeq).toBe(1);
    });
  });

  describe("failTransport", () => {
    it("传输层自身失败 ⇒ failed + 指定 error_code", async () => {
      const { db, budget, service } = makeHarness({
        session: { status: "running" },
      });

      const result = await service.failTransport({
        nodeRunId: db.nodeRun.id,
        attempt: 1,
        errorCode: "TRANSPORT_SETUP_FAILED",
        reason: "clone_node_pending_slice3",
      });

      expect(result).toMatchObject({
        nodeState: "failed",
        won: true,
        budgetOp: "release",
      });
      expect(db.agentRun!.state).toBe("failed");
      expect(db.checkpoints[0].kind).toBe("node_failed");
      expect(budget.release).toHaveBeenCalledTimes(1);
    });

    it("nodeRunId 缺失 ⇒ VALIDATION_FAILED（不静默 no-op）", async () => {
      const { service } = makeHarness({});
      await expect(
        service.failTransport({ nodeRunId: "", attempt: 1, errorCode: "X" }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.VALIDATION_FAILED });
    });

    it("节点已终态 ⇒ 让位（won:false），不重复扣预算", async () => {
      const { db, budget, service } = makeHarness({
        nodeRun: { state: "failed" },
      });

      const result = await service.failTransport({
        nodeRunId: db.nodeRun.id,
        attempt: 1,
        errorCode: "TRANSPORT_SETUP_FAILED",
      });

      expect(result.won).toBe(false);
      expect(budget.release).not.toHaveBeenCalled();
    });
  });

  describe("reconcileBySession（钩子入口）", () => {
    it("不是编排节点的会话 ⇒ null（零写入、零日志噪声）", async () => {
      const { db, service } = makeHarness({ agentRun: null });
      expect(await service.reconcileBySession("s-1", "hook")).toBeNull();
      expect(nodeRunStateWrites(db)).toBe(0);
    });

    it("按 session 反查到 running 的 agent_run ⇒ 走同一条 reconcile", async () => {
      const { db, service } = makeHarness({ session: { status: "succeeded" } });
      const result = await service.reconcileBySession(
        db.agentRun!.sessionId!,
        "hook",
      );
      expect(result).toMatchObject({ action: "succeeded", won: true });
    });

    it("sessionId 为空 ⇒ null", async () => {
      const { service } = makeHarness({});
      expect(await service.reconcileBySession("  ", "hook")).toBeNull();
    });
  });
});
