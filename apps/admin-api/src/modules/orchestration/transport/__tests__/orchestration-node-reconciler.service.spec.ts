import type { DataSource } from "typeorm";
import type { LeaderGateService } from "../../../../common/leader-gate/leader-gate.service";
import type { OrchLeasePort } from "../../dispatch/employee-lease-budget.port";
import type { AgentNodeCompletionService } from "../agent-node-completion.service";
import type {
  AgentNodeReconcileInput,
  AgentNodeReconcileResult,
  FailTransportInput,
  TaskExecutionReconcileInput,
} from "../dto/transport.dto";
import * as gates from "../gate-reconcile-support.util";
import { OrchestrationNodeReconcilerService } from "../orchestration-node-reconciler.service";
import type { RunCompletionCursor } from "../run-completion-reconcile.util";
import { SELECT_RUNNING_SCRIPT_NODES_SQL } from "../script-sop-support.util";
import { SELECT_SLA_BREACHED_NODES_SQL } from "../sla-scan.util";
import {
  SELECT_RUNNING_NODES_SQL,
  SELECT_RUNNING_WAITING_NODES_SQL,
} from "../transport-support.util";

const now = new Date("2026-12-03T12:00:00Z");
const at = (ms: number) => new Date(now.getTime() + ms);

interface NodeRow {
  nodeRunId: string;
  attempt: string;
  startedAt: Date | string | null;
  agentRunId: string;
  sessionId: string | null;
  leaseId: string | null;
  fencingToken: string | null;
  expiresAt: Date | null;
  action: AgentNodeReconcileResult["action"];
  state: "running" | "succeeded" | "failed";
}

function node(
  id: string,
  action: NodeRow["action"] = "noop_session_running",
  overrides: Partial<NodeRow> = {},
): NodeRow {
  return {
    nodeRunId: id,
    attempt: "2",
    startedAt: at(-60_000),
    agentRunId: `agent-${id}`,
    sessionId: `session-${id}`,
    leaseId: `lease-${id}`,
    fencingToken: "17",
    expiresAt: at(149_999),
    action,
    state: "running",
    ...overrides,
  };
}

function harness() {
  const db = {
    agents: new Array<NodeRow>(),
    scripts: new Array<NodeRow>(),
    waiting: new Array<NodeRow>(),
    errors: new Map<string, Error | string>(),
    gate: { isLeader: true },
  };
  const { agents, scripts, waiting, errors, gate } = db;
  const scans = new Map<string, NodeRow[]>([
    [SELECT_RUNNING_NODES_SQL, agents],
    [SELECT_RUNNING_SCRIPT_NODES_SQL, scripts],
    [SELECT_RUNNING_WAITING_NODES_SQL, waiting],
  ]);
  const runPage = jest
    .fn<Promise<(RunCompletionCursor & { hasEnd: boolean })[]>, [unknown[]]>()
    .mockResolvedValue([]);
  const query = jest.fn(async (sql: string, args: unknown[]) => {
    if (errors.has(sql)) throw errors.get(sql);
    const rows = scans.get(sql);
    if (rows) return rows.filter((row) => row.state === "running");
    if (sql === SELECT_SLA_BREACHED_NODES_SQL) return [];
    if (sql === gates.SELECT_DECIDED_HUMAN_APPROVAL_NODES_SQL) return [];
    if (sql === gates.SELECT_DELIVERED_WAIT_EVENT_NODES_SQL) return [];
    if (sql.includes("WITH active_run_page AS")) return runPage(args);
    throw new Error(`Unexpected scan: ${sql}`);
  });

  function finish(row?: NodeRow): AgentNodeReconcileResult {
    if (!row) throw new Error("missing node");
    const { action, nodeRunId, agentRunId, sessionId } = row;
    const won = action === "succeeded" || action === "failed";
    if (won) row.state = action;
    return {
      action,
      nodeRunId,
      agentRunId,
      sessionId,
      nodeState: row.state,
      won,
      checkpointSeq: won ? 1 : null,
      budgetOp: null,
      leaseReleased: won,
    };
  }
  const completion: Pick<
    AgentNodeCompletionService,
    "reconcile" | "reconcileTaskExecution" | "failTransport"
  > = {
    reconcile: jest.fn(async ({ agentRunId }: AgentNodeReconcileInput) =>
      finish(agents.find((r) => r.agentRunId === agentRunId)),
    ),
    reconcileTaskExecution: jest.fn(
      async ({ nodeRunId }: TaskExecutionReconcileInput) =>
        finish(scripts.find((r) => r.nodeRunId === nodeRunId)),
    ),
    failTransport: jest.fn(async ({ nodeRunId }: FailTransportInput) => {
      const row = agents.find((r) => r.nodeRunId === nodeRunId);
      if (!row) throw new Error("missing agent");
      row.action = "failed";
      return { ...finish(row), nodeRunId, nodeState: row.state };
    }),
  };
  const leases: OrchLeasePort = {
    acquire: jest.fn(),
    release: jest.fn(),
    renew: jest.fn(
      async (...[id, token, ttl]: Parameters<OrchLeasePort["renew"]>) => {
        const row = [...agents, ...scripts, ...waiting].find(
          (r) => r.leaseId === id,
        );
        if (!row || String(token) !== row.fencingToken || !ttl)
          throw new Error("fenced");
        row.expiresAt = at(ttl * 1_000);
        return { id, fencingToken: Number(token) };
      },
    ),
  };
  const service = new OrchestrationNodeReconcilerService(
    { query } as unknown as DataSource,
    completion as AgentNodeCompletionService,
    leases,
    gate as LeaderGateService,
  );
  return { service, ...db, runPage, query, completion, leases };
}

describe("OrchestrationNodeReconcilerService 非 SLA 对账", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("非 leader 不扫描；接任后才执行整轮心跳", async () => {
    const { service, gate, query, waiting, leases } = harness();
    waiting.push(node("merge", undefined, { expiresAt: null }));
    gate.isLeader = false;
    await service.handleNodeReconcileCron();
    expect(query).not.toHaveBeenCalled();
    gate.isLeader = true;
    await service.handleNodeReconcileCron();
    expect(leases.renew).toHaveBeenCalledWith("lease-merge", 17n, 300);
  });

  it("未绑定会话只在宽限到点后判死，缺失 startedAt 则立即失败；下一拍不重写", async () => {
    const { service, agents, completion, leases } = harness();
    agents.push(
      node("new", undefined, { sessionId: null, startedAt: at(-999) }),
      node("due", undefined, {
        sessionId: " ",
        startedAt: at(-1000).toISOString(),
        fencingToken: "9007199254740993",
      }),
      node("missing", undefined, { sessionId: null, startedAt: null }),
    );
    const result = await service.reconcileOnce(now, { graceMs: 1000 });
    const reason = "agent_session_not_bound";
    expect(result.failed).toEqual([
      { nodeRunId: "due", reason },
      { nodeRunId: "missing", reason },
    ]);
    expect(result.skipped).toBe(1);
    expect(agents.map((r) => r.state)).toEqual(["running", "failed", "failed"]);
    expect(completion.failTransport).toHaveBeenCalledWith({
      nodeRunId: "due",
      attempt: 2,
      fencingToken: 9007199254740993n,
      errorCode: "TRANSPORT_SETUP_FAILED",
      reason,
      now,
    });
    await service.reconcileOnce(now, { graceMs: 1000 });
    expect(completion.failTransport).toHaveBeenCalledTimes(2);
    expect(completion.reconcile).not.toHaveBeenCalled();
    expect(leases.renew).not.toHaveBeenCalled();
  });

  it("按会话收敛：仅在途和待审批的短租约续期", async () => {
    const { service, agents, completion, leases } = harness();
    agents.push(
      node("done", "succeeded"),
      node("active"),
      node("approval", "await_approval", { sessionId: "  approve  " }),
      node("long", undefined, { expiresAt: at(150_000) }),
      node("detached", undefined, { leaseId: null }),
    );
    const result = await service.reconcileOnce(now);
    expect(completion.reconcile).toHaveBeenCalledWith({
      agentRunId: "agent-approval",
      sessionId: "approve",
      reason: "reconciler",
      now,
    });
    expect(result.renewed).toEqual(["lease-active", "lease-approval"]);
    expect(leases.renew).toHaveBeenCalledTimes(2);
    expect(agents[0].state).toBe("succeeded");
  });

  it("脚本按执行行而非会话收敛，缺任务锚点仍续租；失败节点不再出现在下一拍", async () => {
    const { service, scripts, completion, leases } = harness();
    scripts.push(
      node("finished", "failed"),
      node("sop", "noop_task_running"),
      node("anchor", "noop_task_anchor_missing"),
      node("fresh", "noop_task_running", { expiresAt: at(200_000) }),
      node("lost", "noop_task_running", { leaseId: null }),
    );
    const result = await service.reconcileOnce(now);
    expect(completion.reconcileTaskExecution).toHaveBeenCalledWith({
      nodeRunId: "sop",
      attempt: 2,
      fencingToken: 17n,
      reason: "reconciler:task_execution",
      now,
    });
    expect(completion.reconcile).not.toHaveBeenCalled();
    expect(result.reconciled).toContainEqual({
      nodeRunId: "finished",
      action: "failed",
    });
    expect(result.renewed).toEqual(["lease-sop", "lease-anchor"]);
    const next = await service.reconcileOnce(now);
    expect(next.scanned).toBe(4);
    expect(next.renewed).toEqual([]);
    expect(leases.renew).toHaveBeenCalledTimes(2);
  });

  it("等待节点缺租约、token 非法或 TTL 足够均不续；被接管只告警，不阻断后续心跳", async () => {
    const { service, waiting, leases, errors } = harness();
    errors.set(gates.SELECT_DECIDED_HUMAN_APPROVAL_NODES_SQL, "ticket timeout");
    waiting.push(
      node("absent", undefined, { leaseId: null }),
      node("null", undefined, { fencingToken: null }),
      node("invalid", undefined, { fencingToken: "0" }),
      node("safe", undefined, { expiresAt: at(150_000) }),
      node("taken"),
      node("valid"),
    );
    jest.mocked(leases.renew).mockRejectedValueOnce(new Error("fenced"));
    const result = await service.reconcileOnce(now);
    expect(result).toMatchObject({
      scanned: 6,
      failed: [],
      renewed: ["lease-valid"],
    });
    expect(leases.renew).toHaveBeenCalledTimes(2);
    expect(waiting[4].expiresAt).toEqual(at(149_999));
    expect(waiting[5].expiresAt).toEqual(at(300_000));
    expect(leases.release).not.toHaveBeenCalled();
  });

  it.each([new Error("missing"), "missing"])(
    "隔离单行异常 %p，保留节点归因；续租失败不误报节点失败",
    async (error) => {
      const { service, agents, scripts, waiting, completion, leases } =
        harness();
      scripts.push(node("task"));
      waiting.push(node("held"));
      agents.push(node("session"), node("next"));
      jest
        .mocked(completion.reconcileTaskExecution)
        .mockRejectedValueOnce(error);
      jest.mocked(completion.reconcile).mockRejectedValueOnce(error);
      jest.mocked(leases.renew).mockRejectedValueOnce(error);
      const result = await service.reconcileOnce(now);
      expect(result.failed).toEqual([
        { nodeRunId: "task", reason: "missing" },
        { nodeRunId: "session", reason: "missing" },
      ]);
      expect(result.renewed).toEqual(["lease-next"]);
    },
  );

  it("闸门终态与自愈异常分别归入 reconciled 和 failed，累加并发让位数", async () => {
    const { service, agents } = harness();
    agents.push(node("new", undefined, { sessionId: null, startedAt: now }));
    const gate = "human_approval";
    jest.spyOn(gates, "reconcileDecidedGates").mockResolvedValueOnce({
      scanned: 4,
      skipped: 1,
      healed: ["succeeded", "failed"].map(
        (nodeState): gates.GateReconcileHeal => ({
          gate,
          nodeRunId: `gate-${nodeState}`,
          nodeState,
          checkpointSeq: 1,
          budgetOp: null,
          leaseReleased: true,
        }),
      ),
      failed: [{ gate, nodeRunId: "broken", reason: "gate write failed" }],
    });
    const result = await service.reconcileOnce(now);
    expect(result).toEqual({
      scanned: 5,
      skipped: 2,
      renewed: [],
      failed: [{ nodeRunId: "broken", reason: "gate write failed" }],
      reconciled: [
        { nodeRunId: "gate-succeeded", action: "succeeded" },
        { nodeRunId: "gate-failed", action: "failed" },
      ],
    });
  });

  it.each([new Error("scan failed"), "scan failed"])(
    "辅助扫描异常 %p 不抹掉会话结果；恢复成功前沿用上一页游标",
    async (error) => {
      const { service, runPage, agents, errors, leases } = harness();
      const cursor = {
        state: "running",
        createdAt: "2026-12-01",
        runId: "run-1",
        through: "2026-12-03",
      };
      runPage
        .mockResolvedValueOnce([{ ...cursor, hasEnd: false }])
        .mockRejectedValueOnce(new Error("page failed"));
      await service.reconcileOnce(now, { limit: 1 });
      errors.set(SELECT_RUNNING_SCRIPT_NODES_SQL, error);
      errors.set(SELECT_RUNNING_WAITING_NODES_SQL, error);
      jest.spyOn(gates, "reconcileDecidedGates").mockRejectedValueOnce(error);
      agents.push(node("alive"));
      const result = await service.reconcileOnce(now, { limit: 1 });
      expect(result.renewed).toEqual(["lease-alive"]);
      expect(leases.renew).toHaveBeenCalledWith("lease-alive", 17n, 300);
      await service.reconcileOnce(now, { limit: 1 });
      const pageArgs = ["running", "2026-12-01", "run-1", "2026-12-03", 1];
      expect(runPage).toHaveBeenNthCalledWith(2, pageArgs);
      expect(runPage).toHaveBeenNthCalledWith(3, pageArgs);
    },
  );
});
