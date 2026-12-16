import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import type { EmployeeLeaseService } from "../src/modules/employee/lease/employee-lease.service";
import type { OrchestrationNodeRoute } from "../src/modules/orchestration/transport/script-sop-transport.adapter";
import type { OrchestrationDispatchAgentNodeInput } from "../src/modules/orchestration/dispatch/orchestration-dispatch.port";

export interface Fixture {
  graphId: string;
  nodeId: string;
  runId: string;
  nodeRunId: string;
  agentRunId: string;
  workItemId: string;
  traceId: string;
  allocationId: string;
  leaseId: string;
  fencingToken: number;
}

interface BranchSeed {
  nodeRunId: string;
  state: string;
  result?: Record<string, unknown> | null;
  /** 分支自己的 `budget_allocation_id`（短路取消按 forkBudgetRu 退回该分配）。 */
  allocationId?: string | null;
  /** 分支是否持有 `node:<nodeRunId>` 租约（短路取消按 holderRunId 释放）。 */
  holdLease?: boolean;
  /** 分支 `sla_at`：`escalated`/`blocked` 按 DDL 必填（`chk_orch_node_run_sla`）。 */
  slaAt?: Date | null;
}

export interface SeedOptions {
  /** `orchestration_node.join_policy`；null = 未声明（brain）。 */
  joinPolicy?: string | null;
  /** fork 子分支（`input_snapshot.forkParentNodeRunId` 指向本节点）。 */
  branches?: BranchSeed[];
  /** `node_run.assigned_employee_id`（真实 brain adapter 的员工上下文来源）。 */
  assignedEmployeeId?: string | null;
  nodeRunState?: string;
  /** `node_run.started_at`（默认 now()）。 */
  startedAt?: Date;
  /** `node_run.sla_at`（start 按 node.sla_ms 写下；null = 未配 SLA）。 */
  slaAt?: Date | null;
}

/**
 * 一个 running 的 merge 节点实例：图 + merge 节点(+ 分支节点) + run +
 * node_run + agent_run + 预算分配 + 节点租约，外加可选的 fork 子分支行。
 *
 * 刻意**不走** `NodeRuntimeService.start`：本套件验的是「节点已经 running 之后」
 * 的裁决与终态回放（start 的门禁另有 real-pg 套件）。
 */
export async function seedMergeNode(
  db: DataSource,
  leases: EmployeeLeaseService,
  runTag: string,
  options: SeedOptions,
): Promise<Fixture> {
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  const agentRunId = randomUUID();
  const workItemId = randomUUID();
  const traceId = randomUUID();
  const allocationId = randomUUID();

  await db.query(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key")
     VALUES ($1,$2,1,$3,'{"nodes":1}'::jsonb,'active',$4)`,
    [graphId, `t3-graph-${runTag}`, randomUUID(), `t3-graph:${graphId}`],
  );
  await db.query(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","config","max_attempts","join_policy")
     VALUES ($1,$2,$3,'merge_decision',$4::jsonb,1,$5)`,
    [
      nodeId,
      graphId,
      `merge-${runTag}-${nodeId.slice(0, 4)}`,
      JSON.stringify({}),
      options.joinPolicy ?? null,
    ],
  );
  await db.query(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state","idempotency_key")
     VALUES ($1,$2,1,$3,$4,'running',$5)`,
    [runId, graphId, workItemId, traceId, `t3-run:${runId}`],
  );
  await db.query(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","period","amount_ru","reserved","settled")
     VALUES ($1,'employee',$2, tstzrange(now() - interval '1 hour', now() + interval '1 day'),
             10.0000, 4.0000, 0.0000)`,
    [allocationId, randomUUID()],
  );
  await db.query(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","join_policy","input_snapshot",
        "checkpoint_seq","budget_allocation_id","owner_user_id","dedupe_key",
        "started_at","assigned_employee_id","sla_at")
     VALUES ($1,$2,$3,$4,1,$5,$6::jsonb,0,$7,$8,$9,$10::timestamptz,$11,$12::timestamptz)`,
    [
      nodeRunId,
      runId,
      nodeId,
      options.nodeRunState ?? "running",
      options.joinPolicy ?? null,
      JSON.stringify({ policyVersion: "pv-e2e" }),
      allocationId,
      null,
      `${runId}:${nodeId}`,
      (options.startedAt ?? new Date()).toISOString(),
      options.assignedEmployeeId ?? null,
      options.slaAt ? options.slaAt.toISOString() : null,
    ],
  );
  await db.query(
    `INSERT INTO "agent_run"
       ("id","node_run_id","work_item_id","employee_id","attempt","state",
        "idempotency_key","input_snapshot")
     VALUES ($1,$2,$3,$4,1,'running',$5,$6::jsonb)`,
    [
      agentRunId,
      nodeRunId,
      workItemId,
      randomUUID(),
      `t3-agent-run:${agentRunId}`,
      JSON.stringify({}),
    ],
  );

  // 分支：每个分支一个独立节点 + 一条 fork 子 node_run。
  for (const [index, branch] of (options.branches ?? []).entries()) {
    const branchNodeId = randomUUID();
    await db.query(
      `INSERT INTO "orchestration_node"
         ("id","graph_id","node_key","node_type","config","max_attempts")
       VALUES ($1,$2,$3,'agent_run','{}'::jsonb,1)`,
      [
        branchNodeId,
        graphId,
        `branch-${index}-${runTag}-${branchNodeId.slice(0, 4)}`,
      ],
    );
    await db.query(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","input_snapshot","result",
          "checkpoint_seq","budget_allocation_id","dedupe_key","started_at",
          "finished_at","sla_at")
       VALUES ($1,$2,$3,$4,1,$5::jsonb,$6::jsonb,0,$7,$8, now(), now(),
               $9::timestamptz)`,
      [
        branch.nodeRunId,
        runId,
        branchNodeId,
        branch.state,
        JSON.stringify({
          forkParentNodeRunId: nodeRunId,
          forkBudgetRu: "1.0000",
        }),
        branch.result === undefined || branch.result === null
          ? null
          : JSON.stringify(branch.result),
        branch.allocationId ?? null,
        `${runId}:branch:${branchNodeId}`,
        branch.slaAt ? branch.slaAt.toISOString() : null,
      ],
    );
    if (branch.holdLease) {
      // holderRunId = 分支自己的 node_run：短路取消按 holderRunId 查租约并释放。
      await leases.acquire(
        `node:${branch.nodeRunId}`,
        branch.nodeRunId,
        300,
        "exclusive",
      );
    }
  }

  const lease = await leases.acquire(
    `node:${nodeRunId}`,
    nodeRunId,
    300,
    "exclusive",
  );
  return {
    graphId,
    nodeId,
    runId,
    nodeRunId,
    agentRunId,
    workItemId,
    traceId,
    allocationId,
    leaseId: lease.id,
    fencingToken: Number(lease.fencingToken),
  };
}

export function routeOf(joinPolicy: string | null): OrchestrationNodeRoute {
  return {
    nodeType: "merge_decision",
    config: {},
    nodeKey: `merge-${joinPolicy ?? "brain"}`,
  };
}

/** dispatch worker 交给端口的入参（与 `buildDispatchAgentNodeInput` 同形）。 */
export function portInput(
  f: Fixture,
  overrides: Partial<OrchestrationDispatchAgentNodeInput> = {},
): OrchestrationDispatchAgentNodeInput {
  return {
    nodeRunId: f.nodeRunId,
    runId: f.runId,
    nodeId: f.nodeId,
    attempt: 1,
    agentRunId: f.agentRunId,
    workItemId: f.workItemId,
    employeeId: randomUUID(),
    cloneId: null,
    ownerUserId: null,
    budgetAllocationId: f.allocationId,
    traceId: f.traceId,
    inputSnapshot: { policyVersion: "pv-e2e" },
    lease: { leaseId: f.leaseId, fencingToken: f.fencingToken },
    correlationId: null,
    ...overrides,
  };
}

/**
 * 两条都成功、都带产出的 fork 分支。**每次调用新建 id**：node_run 主键全局唯一，
 * 跨用例共享同一组 id 会撞 pkey。
 */
export function twoSuccess(): BranchSeed[] {
  return [
    { nodeRunId: randomUUID(), state: "succeeded", result: { answer: "A" } },
    { nodeRunId: randomUUID(), state: "succeeded", result: { answer: "B" } },
  ];
}
