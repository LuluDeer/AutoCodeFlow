import { createFakeDb } from "./transport-fake-db.helper";
import { AgentNodeCompletionService } from "../agent-node-completion.service";
import { ORCH_TASK_ERROR_CODES } from "../script-sop-support.util";
import { DOMAIN_EVENTS } from "../../../../common/events/domain-events";

/**
 * P4-D T2 · script/sop 的终态收敛单测（AGENTS §4.4 第 2 级）。
 *
 * 钉的是「执行行终态 → 节点终态」的映射与**复用的赢家判据**：锚点缺失/在途
 * 一律零写入，终态才写 node_run/agent_run/checkpoint/span/预算/租约，旧 token
 * 409 且零写入。真 PG 的事务与并发由
 * `test/orchestration-transport-script.e2e-spec.ts` 覆盖。
 */
const NODE_RUN_ID = "55555555-5555-5555-5555-555555555555";
const TASK_ID = "12121212-1212-1212-1212-121212121212";

function makeService(init: Parameters<typeof createFakeDb>[0]) {
  const db = createFakeDb(init);
  const budget = {
    settle: jest.fn(async () => undefined),
    release: jest.fn(async () => undefined),
  };
  const leases = { release: jest.fn(async () => undefined) };
  const eventBus = { emit: jest.fn() };
  const service = new AgentNodeCompletionService(
    db.dataSource as never,
    budget as never,
    leases as never,
    undefined,
    eventBus as never,
  );
  return { db, service, budget, leases, eventBus };
}

describe("AgentNodeCompletionService.reconcileTaskExecution", () => {
  it("没有 taskId 锚点 ⇒ noop_task_anchor_missing，零写入", async () => {
    const h = makeService({ anchorTaskId: null, latestExecution: null });
    const result = await h.service.reconcileTaskExecution({
      nodeRunId: NODE_RUN_ID,
      attempt: 1,
      reason: "unit",
    });
    expect(result.action).toBe("noop_task_anchor_missing");
    expect(result.won).toBe(false);
    expect(h.db.checkpoints).toHaveLength(0);
    expect(h.db.spans).toHaveLength(0);
    expect(h.budget.settle).not.toHaveBeenCalled();
    expect(h.budget.release).not.toHaveBeenCalled();
  });

  it("执行行仍在途（pending/running/waiting）⇒ noop_task_running，节点保持 running", async () => {
    const h = makeService({
      anchorTaskId: TASK_ID,
      latestExecution: { status: "running" },
    });
    const result = await h.service.reconcileTaskExecution({
      nodeRunId: NODE_RUN_ID,
      attempt: 1,
      reason: "unit",
    });
    expect(result.action).toBe("noop_task_running");
    expect(result.nodeState).toBe("running");
    expect(h.db.nodeRun.state).toBe("running");
    expect(h.db.checkpoints).toHaveLength(0);
  });

  it("执行 success ⇒ 节点 succeeded + node_done + node.end span + 预算 settle + 租约释放", async () => {
    const h = makeService({
      anchorTaskId: TASK_ID,
      latestExecution: {
        status: "success",
        result: { conclusion: "脚本产出 42 条" },
      },
    });
    const result = await h.service.reconcileTaskExecution({
      nodeRunId: NODE_RUN_ID,
      attempt: 1,
      reason: "unit",
    });
    expect(result.action).toBe("succeeded");
    expect(result.won).toBe(true);
    expect(h.db.nodeRun.state).toBe("succeeded");
    expect(h.db.checkpoints).toHaveLength(1);
    expect(h.db.checkpoints[0].kind).toBe("node_done");
    expect(h.db.checkpoints[0].cursor).toMatchObject({ taskId: TASK_ID });
    expect(h.db.spans.map((s) => s.kind)).toContain("node.end");
    expect(h.budget.settle).toHaveBeenCalledTimes(1);
    expect(h.budget.release).not.toHaveBeenCalled();
    expect(h.leases.release).toHaveBeenCalledTimes(1);
  });

  it("执行 timeout ⇒ 节点 failed + node_failed + error_code ORCH_TASK_TIMEOUT + 预算 release", async () => {
    const h = makeService({
      anchorTaskId: TASK_ID,
      latestExecution: { status: "timeout", errorMessage: "超时" },
    });
    const result = await h.service.reconcileTaskExecution({
      nodeRunId: NODE_RUN_ID,
      attempt: 1,
      reason: "unit",
    });
    expect(result.action).toBe("failed");
    expect(result.nodeState).toBe("failed");
    expect(h.db.nodeRun.state).toBe("failed");
    expect(h.db.checkpoints[0].kind).toBe("node_failed");
    expect(h.budget.release).toHaveBeenCalledTimes(1);
    expect(h.budget.settle).not.toHaveBeenCalled();
    expect(ORCH_TASK_ERROR_CODES.taskTimeout).toBe("ORCH_TASK_TIMEOUT");
  });

  it("failed / killed / cancelled ⇒ 都是 failed（节点侧没有「被人停掉」这个终态）", async () => {
    for (const status of ["failed", "killed", "cancelled"]) {
      const h = makeService({
        anchorTaskId: TASK_ID,
        latestExecution: { status },
      });
      const result = await h.service.reconcileTaskExecution({
        nodeRunId: NODE_RUN_ID,
        attempt: 1,
        reason: "unit",
      });
      expect(result.action).toBe("failed");
      expect(h.db.nodeRun.state).toBe("failed");
      expect(h.budget.release).toHaveBeenCalledTimes(1);
    }
  });

  it("旧 token ⇒ 409 ORCH_CHECKPOINT_FENCED，node_run/checkpoint/span/预算零变化", async () => {
    const h = makeService({
      anchorTaskId: TASK_ID,
      latestExecution: { status: "success" },
      lease: { fencingToken: "9" },
    });
    await expect(
      h.service.reconcileTaskExecution({
        nodeRunId: NODE_RUN_ID,
        attempt: 1,
        fencingToken: 8,
        reason: "unit",
      }),
    ).rejects.toMatchObject({ errorCode: "ORCH_CHECKPOINT_FENCED" });

    expect(h.db.nodeRun.state).toBe("running");
    expect(h.db.checkpoints).toHaveLength(0);
    expect(h.db.spans).toHaveLength(0);
    expect(h.budget.settle).not.toHaveBeenCalled();
    expect(h.budget.release).not.toHaveBeenCalled();
    expect(h.leases.release).not.toHaveBeenCalled();
  });

  it("节点已终态 ⇒ idempotent_terminal（让位，零重复副作用）", async () => {
    const h = makeService({
      anchorTaskId: TASK_ID,
      latestExecution: { status: "success" },
      nodeRun: { state: "succeeded" },
    });
    const result = await h.service.reconcileTaskExecution({
      nodeRunId: NODE_RUN_ID,
      attempt: 1,
      reason: "unit",
    });
    expect(result.action).toBe("idempotent_terminal");
    expect(result.won).toBe(false);
    expect(h.db.checkpoints).toHaveLength(0);
    expect(h.budget.settle).not.toHaveBeenCalled();
  });

  it("nodeRunId 缺失 ⇒ VALIDATION_FAILED（不静默 noop）", async () => {
    const h = makeService({});
    await expect(
      h.service.reconcileTaskExecution({
        nodeRunId: "",
        attempt: 1,
        reason: "x",
      }),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
  });

  /**
   * W3-7（R39 残余）：script/sop 任务执行事件 `orchestration.task.completed`。
   * 钉：终态赢家发一次、载荷锚点齐全；总线抛错 fail-open；终态重放不重复发。
   */
  describe("W3-7 任务执行事件", () => {
    /** 只挑出本切片新增的 task.completed 调用（同一路径还会发既有 node/run 事件）。 */
    function taskCalls(h: ReturnType<typeof makeService>) {
      return h.eventBus.emit.mock.calls.filter(
        (args) => args[0] === DOMAIN_EVENTS.ORCH_TASK_COMPLETED,
      );
    }

    it("执行 success ⇒ 发一次 task.completed（status=success, state=succeeded）", async () => {
      const h = makeService({
        anchorTaskId: TASK_ID,
        latestExecution: { status: "success", result: { conclusion: "42 条" } },
      });
      await h.service.reconcileTaskExecution({
        nodeRunId: NODE_RUN_ID,
        attempt: 1,
        reason: "unit",
      });

      expect(taskCalls(h)).toHaveLength(1);
      const [, payload] = taskCalls(h)[0] as [string, Record<string, unknown>];
      expect(payload).toMatchObject({
        nodeRunId: NODE_RUN_ID,
        taskId: TASK_ID,
        executionId: "abababab-abab-abab-abab-abababababab",
        status: "success",
        state: "succeeded",
        attempt: 1,
        completedAt: expect.any(String),
      });
    });

    it("执行 timeout ⇒ 发一次 state=failed（errorCode 落载荷）", async () => {
      const h = makeService({
        anchorTaskId: TASK_ID,
        latestExecution: { status: "timeout", errorMessage: "超时" },
      });
      await h.service.reconcileTaskExecution({
        nodeRunId: NODE_RUN_ID,
        attempt: 1,
        reason: "unit",
      });

      expect(taskCalls(h)).toHaveLength(1);
      const [, payload] = taskCalls(h)[0] as [string, Record<string, unknown>];
      expect(payload).toMatchObject({
        status: "timeout",
        state: "failed",
        errorCode: expect.any(String),
      });
    });

    it("总线 emit 抛错 ⇒ 主流程仍成功（fail-open）", async () => {
      const h = makeService({
        anchorTaskId: TASK_ID,
        latestExecution: { status: "success" },
      });
      h.eventBus.emit.mockImplementationOnce(() => {
        throw new Error("bus down");
      });
      await expect(
        h.service.reconcileTaskExecution({
          nodeRunId: NODE_RUN_ID,
          attempt: 1,
          reason: "unit",
        }),
      ).resolves.toMatchObject({ won: true });
      expect(h.db.nodeRun.state).toBe("succeeded");
    });

    it("节点已终态 ⇒ 不重复发事件", async () => {
      const h = makeService({
        anchorTaskId: TASK_ID,
        latestExecution: { status: "success" },
        nodeRun: { state: "succeeded" },
      });
      await h.service.reconcileTaskExecution({
        nodeRunId: NODE_RUN_ID,
        attempt: 1,
        reason: "unit",
      });
      expect(taskCalls(h)).toHaveLength(0);
    });
  });
});
