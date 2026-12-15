/**
 * 造数：锁序压测用的 run / node_run / 租约 / 预算分配 / 员工绑定。
 *
 * 只写独立 schema（见 helper），每轮用新的 run，避免轮次之间共享行。
 */
import { randomUUID } from "node:crypto";

import { USER_ID, query } from "./lock-order.helper";

export interface SeededRun {
  graphId: string;
  runId: string;
  allocationId: string;
  employeeId: string;
  cloneId: string;
  stopNodeId: string;
  /** 按 dedupe_key 升序，与 SELECT_RUN_BLOCKED_NODES_SQL 的 ORDER BY 一致。 */
  nodeRunIds: string[];
  traceId: string;
}

/** 节点主租约（active，token 递增由 counter 表保证）。 */
export async function putLease(
  nodeRunId: string,
  token: number,
): Promise<void> {
  const key = `node:${nodeRunId}`;
  await query(
    `INSERT INTO "resource_lease"
       ("id","resource_key","holder_run_id","fencing_token","expires_at")
     VALUES ($1::uuid,$2,$3,$4,now() + interval '5 minutes')`,
    [randomUUID(), key, nodeRunId, token],
  );
  await query(
    `INSERT INTO "resource_lease_counter" ("resource_key","last_token")
     VALUES ($1,$2)
     ON CONFLICT ("resource_key") DO UPDATE
       SET "last_token" = GREATEST("resource_lease_counter"."last_token", EXCLUDED."last_token")`,
    [key, token],
  );
}

/**
 * A 组：一条 `paused` run + N 个 `blocked` 节点实例（同一份预算分配）。
 *
 * 关键口径与 run 级 resume 的门禁一致：run.state='paused'、节点 state='blocked'、
 * 每个节点的 allocation `reserved > 0`、员工绑定带 owner_user_id=调用者。
 */
export async function seedResumedRun(
  blockedNodeCount: number,
): Promise<SeededRun> {
  const graphId = randomUUID();
  const runId = randomUUID();
  const allocationId = randomUUID();
  const employeeId = randomUUID();
  const cloneId = randomUUID();
  const boId = randomUUID();
  const rootWorkItemId = randomUUID();
  const traceId = `trace-${runId}`;

  await query(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2,1,$3::uuid,'{}'::jsonb,'active',$4,now(),now())`,
    [graphId, `lo-${runId}`, employeeId, `g-${runId}`],
  );
  await query(
    `INSERT INTO "employee" ("id","manager_id","grade","name","status","created_at","updated_at")
     VALUES ($1::uuid,NULL,'L2','lo','published',now(),now())`,
    [employeeId],
  );
  await query(`INSERT INTO "employee_clone" ("id") VALUES ($1::uuid)`, [
    cloneId,
  ]);
  await query(`INSERT INTO "employee_version" ("id") VALUES ($1::uuid)`, [
    randomUUID(),
  ]);
  await query(
    `INSERT INTO "business_object"
       ("id","object_type","external_ref","name","version","created_at","updated_at")
     VALUES ($1::uuid,'internal',$2,'lo',1,now(),now())`,
    [boId, `bo-${runId}`],
  );
  await query(
    `INSERT INTO "work_item"
       ("id","employee_id","clone_id","business_object_id","policy_version","source","state",
        "acceptance_criteria","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'lo-pg','human','created',
             '{}'::jsonb,$5,now(),now())`,
    [rootWorkItemId, employeeId, cloneId, boId, `root-${runId}`],
  );
  await query(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","parent_id","period","amount_ru","reserved","settled","created_at","updated_at")
     VALUES ($1::uuid,'run',$2::uuid,NULL,
             '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,
             100.0000,1.0000,0,now(),now())`,
    [allocationId, runId],
  );
  await query(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state",
        "idempotency_key","context_snapshot","created_at")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,'paused',$5,'{}'::jsonb,now())`,
    [runId, graphId, rootWorkItemId, traceId, `run-${runId}`],
  );

  const nodeRunIds: string[] = [];
  let stopNodeId = "";
  for (let index = 0; index < blockedNodeCount; index += 1) {
    const nodeId = randomUUID();
    const nodeRunId = randomUUID();
    nodeRunIds.push(nodeRunId);
    if (index === 0) stopNodeId = nodeId;
    await query(
      `INSERT INTO "orchestration_node"
         ("id","graph_id","node_key","node_type","join_policy","config","max_attempts","created_at")
       VALUES ($1::uuid,$2::uuid,$3,'employee_node','all','{"maxFanout":16}'::jsonb,1,now())`,
      [
        nodeId,
        graphId,
        `n-${String(index).padStart(3, "0")}-${nodeId.slice(0, 6)}`,
      ],
    );
    await query(
      `INSERT INTO "employee_node"
         ("id","node_id","employee_id","clone_id","owner_user_id","grant_snapshot",
          "policy_version","human_owner_user_id","created_at")
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,
               '{"tools":["read","write"]}'::jsonb,'lo-pg',$5,now())`,
      [randomUUID(), nodeId, employeeId, cloneId, USER_ID],
    );
    await query(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
          "owner_user_id","input_snapshot","budget_allocation_id","dedupe_key","sla_at")
       VALUES ($1::uuid,$2::uuid,$3::uuid,'blocked',1,'all',$4::uuid,$5,
               '{"policyVersion":"lo-pg"}'::jsonb,$6::uuid,$7,now() + interval '30 minutes')`,
      [
        nodeRunId,
        runId,
        nodeId,
        employeeId,
        USER_ID,
        allocationId,
        // 确定性 dedupe_key：ORDER BY dedupe_key 与 seed 顺序一致。
        `nr-${String(index).padStart(3, "0")}-${nodeRunId.slice(0, 8)}`,
      ],
    );
  }

  return {
    graphId,
    runId,
    allocationId,
    employeeId,
    cloneId,
    stopNodeId,
    nodeRunIds,
    traceId,
  };
}

export interface SeededStartSet {
  graphId: string;
  runId: string;
  nodeId: string;
  allocationId: string;
  employeeId: string;
  workItemId: string;
  /** 同一个 node + 同一 employee + clone_id = NULL 的多条 queued 实例。 */
  nodeRunIds: string[];
}

/**
 * B 组：一张图一个 `employee_node` 节点，M 条 `queued` 实例都指向同一个
 * (node_id, employee_id, clone_id=NULL) 唯一绑定键，各自持一条 active 租约。
 *
 * 这样 M 个 `start` 并发时唯一冲突面只剩 `uq_employee_node_binding`——
 * 正是要被 upsert 掉的那个 SELECT→INSERT 窗口。
 */
export async function seedSharedBindingStarts(
  nodeRunCount: number,
): Promise<SeededStartSet> {
  const graphId = randomUUID();
  const runId = randomUUID();
  const nodeId = randomUUID();
  const allocationId = randomUUID();
  const employeeId = randomUUID();
  const boId = randomUUID();
  const rootWorkItemId = randomUUID();

  await query(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2,1,$3::uuid,'{}'::jsonb,'active',$4,now(),now())`,
    [graphId, `lo-start-${runId}`, employeeId, `gs-${runId}`],
  );
  await query(
    `INSERT INTO "employee" ("id","manager_id","grade","name","status","created_at","updated_at")
     VALUES ($1::uuid,NULL,'L2','lo','published',now(),now())`,
    [employeeId],
  );
  await query(
    `INSERT INTO "business_object"
       ("id","object_type","external_ref","name","version","created_at","updated_at")
     VALUES ($1::uuid,'internal',$2,'lo',1,now(),now())`,
    [boId, `bo-${runId}`],
  );
  await query(
    `INSERT INTO "work_item"
       ("id","employee_id","clone_id","business_object_id","policy_version","source","state",
        "acceptance_criteria","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2::uuid,NULL,$3::uuid,'lo-pg','human','created',
             '{}'::jsonb,$4,now(),now())`,
    [rootWorkItemId, employeeId, boId, `root-${runId}`],
  );
  await query(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","parent_id","period","amount_ru","reserved","settled","created_at","updated_at")
     VALUES ($1::uuid,'run',$2::uuid,NULL,
             '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,
             100.0000,1.0000,0,now(),now())`,
    [allocationId, runId],
  );
  await query(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state",
        "idempotency_key","context_snapshot","created_at")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,'running',$5,'{}'::jsonb,now())`,
    [runId, graphId, rootWorkItemId, `trace-${runId}`, `run-${runId}`],
  );
  await query(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","join_policy","config","max_attempts","created_at")
     VALUES ($1::uuid,$2::uuid,'shared','employee_node','all','{}'::jsonb,3,now())`,
    [nodeId, graphId],
  );

  const nodeRunIds: string[] = [];
  for (let index = 0; index < nodeRunCount; index += 1) {
    const nodeRunId = randomUUID();
    nodeRunIds.push(nodeRunId);
    await query(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
          "assigned_clone_id","owner_user_id","input_snapshot","budget_allocation_id",
          "dedupe_key","sla_at")
       VALUES ($1::uuid,$2::uuid,$3::uuid,'queued',$8::int,'all',$4::uuid,NULL,$5,
               '{}'::jsonb,$6::uuid,$7,now() + interval '30 minutes')`,
      [
        nodeRunId,
        runId,
        nodeId,
        employeeId,
        USER_ID,
        allocationId,
        `nr-${String(index).padStart(3, "0")}-${nodeRunId.slice(0, 8)}`,
        // uq_orch_node_run_attempt 是 (run_id,node_id,attempt)：同一 node 的多条
        // 实例必须用不同 attempt，否则造数自己就撞唯一索引。
        index + 1,
      ],
    );
    await putLease(nodeRunId, 1);
  }

  return {
    graphId,
    runId,
    nodeId,
    allocationId,
    employeeId,
    workItemId: rootWorkItemId,
    nodeRunIds,
  };
}
