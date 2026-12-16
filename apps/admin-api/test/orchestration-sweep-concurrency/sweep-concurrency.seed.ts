/**
 * 造数夹具：run + node_run 链 + run-scope 预算分配 + 节点切片 + 租约 + agent_run。
 *
 * 与 `test/orchestration-kill-restart`、`reclaim.real-pg.spec.ts` 同口径：只往本切片
 * 独立 schema 里 INSERT，不写 public、不碰生产库；终态时间由 `finishedAgoSec` 控制，
 * 用于验证 sweep 的 grace 硬条件。
 */
import { randomUUID } from "node:crypto";

import { RUN, USER_ID, query } from "./sweep-concurrency.helper";

export interface SeedNodeInput {
  state: string;
  slice?: string;
  leaseToken?: number;
  leaseExpiresInSec?: number;
  agentRun?: boolean;
  /** 终态节点 finished_at 距今秒数；null=不写；省略时终态默认 1 小时前。 */
  finishedAgoSec?: number | null;
}

export interface SeedRunInput {
  runState?: string;
  /** run finished_at 距今秒数；null=不写。 */
  runFinishedAgoSec?: number | null;
  reserved?: string;
  amountRu?: string;
  nodes: SeedNodeInput[];
}

export interface SeededNode {
  nodeRunId: string;
  nodeId: string;
  state: string;
  slice: string | null;
  leaseId: string | null;
  leaseKey: string | null;
  fencingToken: number | null;
  agentRunId: string | null;
}

export interface SeededRun {
  graphId: string;
  runId: string;
  allocationId: string;
  employeeId: string;
  cloneId: string;
  rootWorkItemId: string;
  traceId: string;
  nodes: SeededNode[];
}

export interface SeededOrphan {
  reserved: string;
  seed: SeededRun;
}

/**
 * 批量造「终态 run + run-scope 预留 + 单个终态节点切片与 active 租约」的孤儿：
 * 并发 sweep 场景的公共 input。断言仍留在各自 spec。
 */
export async function seedTerminalOrphans(
  amounts: string[],
  opts: {
    stateFor?: (index: number) => string;
    tokenBase?: number;
    finishedAgoSec?: number;
    amountRu?: string;
  } = {},
): Promise<SeededOrphan[]> {
  const seeded: SeededOrphan[] = [];
  for (const [index, reserved] of amounts.entries()) {
    const state = opts.stateFor ? opts.stateFor(index) : "failed";
    seeded.push({
      reserved,
      seed: await seedRun({
        runState: state,
        runFinishedAgoSec: opts.finishedAgoSec ?? 3600,
        reserved,
        ...(opts.amountRu ? { amountRu: opts.amountRu } : {}),
        nodes: [
          {
            state,
            slice: reserved,
            leaseToken: (opts.tokenBase ?? 100) + index,
            finishedAgoSec: opts.finishedAgoSec ?? 3600,
          },
        ],
      }),
    });
  }
  return seeded;
}

const TERMINAL_NODE_STATES = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "taken_over",
]);

export async function seedRun(input: SeedRunInput): Promise<SeededRun> {
  const now = Date.now();
  const graphId = randomUUID();
  const runId = randomUUID();
  const allocationId = randomUUID();
  const employeeId = randomUUID();
  const cloneId = randomUUID();
  const boId = randomUUID();
  const rootWorkItemId = randomUUID();
  const traceId = `trace-${RUN}-${runId.slice(0, 8)}`;

  await query(
    `INSERT INTO "employee" ("id","manager_id","grade","name","status","created_at","updated_at")
     VALUES ($1::uuid,NULL,'L2','sweepconc','published',now(),now())`,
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
     VALUES ($1::uuid,'internal',$2,'sweepconc',1,now(),now())`,
    [boId, `bo-${runId}`],
  );
  await query(
    `INSERT INTO "work_item"
       ("id","employee_id","clone_id","business_object_id","policy_version","source","state",
        "acceptance_criteria","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'p4b-pg','human','created',
             '{}'::jsonb,$5,now(),now())`,
    [rootWorkItemId, employeeId, cloneId, boId, `root-${runId}`],
  );
  await query(
    `INSERT INTO "orchestration_graph"
       ("id","name","version","owner_employee_id","spec","status","dedupe_key","created_at","updated_at")
     VALUES ($1::uuid,$2,1,$3::uuid,'{}'::jsonb,'active',$4,now(),now())`,
    [graphId, `sc-${RUN}-${runId.slice(0, 8)}`, employeeId, `g-${runId}`],
  );
  await query(
    `INSERT INTO "budget_allocation"
       ("id","scope","scope_id","parent_id","period","amount_ru","reserved","settled","created_at","updated_at")
     VALUES ($1::uuid,'run',$2::uuid,NULL,
             '[2026-01-01 00:00:00+00,2027-01-01 00:00:00+00)'::tstzrange,
             $3::numeric,$4::numeric,0,now(),now())`,
    [
      allocationId,
      runId,
      input.amountRu ?? "100.0000",
      input.reserved ?? "0.0000",
    ],
  );
  const runFinishedAt =
    input.runFinishedAgoSec === null || input.runFinishedAgoSec === undefined
      ? null
      : new Date(now - input.runFinishedAgoSec * 1000);
  await query(
    `INSERT INTO "orchestration_run"
       ("id","graph_id","graph_version","root_work_item_id","trace_id","state",
        "idempotency_key","context_snapshot","created_at","finished_at")
     VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,$5,$6,'{}'::jsonb,
             $7::timestamptz,$8::timestamptz)`,
    [
      runId,
      graphId,
      rootWorkItemId,
      traceId,
      input.runState ?? "running",
      `run-${runId}`,
      new Date(now - 2 * 3600 * 1000),
      runFinishedAt,
    ],
  );

  const nodes: SeededNode[] = [];
  for (const [index, spec] of input.nodes.entries()) {
    nodes.push(
      await seedNodeRun({
        index,
        graphId,
        runId,
        allocationId,
        employeeId,
        cloneId,
        rootWorkItemId,
        spec,
        now,
      }),
    );
  }

  return {
    graphId,
    runId,
    allocationId,
    employeeId,
    cloneId,
    rootWorkItemId,
    traceId,
    nodes,
  };
}

async function seedNodeRun(args: {
  index: number;
  graphId: string;
  runId: string;
  allocationId: string;
  employeeId: string;
  cloneId: string;
  rootWorkItemId: string;
  spec: SeedNodeInput;
  now: number;
}): Promise<SeededNode> {
  const {
    index,
    graphId,
    runId,
    allocationId,
    employeeId,
    cloneId,
    rootWorkItemId,
    spec,
    now,
  } = args;
  const nodeId = randomUUID();
  const nodeRunId = randomUUID();
  await query(
    `INSERT INTO "orchestration_node"
       ("id","graph_id","node_key","node_type","join_policy","config","max_attempts","created_at")
     VALUES ($1::uuid,$2::uuid,$3,'employee_node','all','{"maxFanout":16}'::jsonb,1,now())`,
    [nodeId, graphId, `n-${index}-${nodeRunId.slice(0, 6)}`],
  );
  await query(
    `INSERT INTO "employee_node"
       ("id","node_id","employee_id","clone_id","owner_user_id","grant_snapshot",
        "policy_version","human_owner_user_id","created_at")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,
             '{"tools":["read","write"]}'::jsonb,'p4b-pg',$5,now())`,
    [randomUUID(), nodeId, employeeId, cloneId, USER_ID],
  );
  const finishedAgo =
    spec.finishedAgoSec !== undefined
      ? spec.finishedAgoSec
      : TERMINAL_NODE_STATES.has(spec.state)
        ? 3600
        : null;
  const finishedAt =
    finishedAgo === null ? null : new Date(now - finishedAgo * 1000);
  const startedAt = new Date(now - 2 * 3600 * 1000);
  const slaAt =
    spec.state === "blocked" || spec.state === "escalated"
      ? new Date(now + 30 * 60 * 1000)
      : null;
  const snapshot: Record<string, unknown> = { policyVersion: "p4b-pg" };
  if (spec.slice !== undefined) snapshot.forkBudgetRu = spec.slice;
  await query(
    `INSERT INTO "orchestration_node_run"
       ("id","run_id","node_id","state","attempt","join_policy","assigned_employee_id",
        "owner_user_id","input_snapshot","budget_allocation_id","dedupe_key",
        "sla_at","started_at","finished_at")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4,1,'all',$5::uuid,$6,
             $7::jsonb,$8::uuid,$9,$10::timestamptz,$11::timestamptz,$12::timestamptz)`,
    [
      nodeRunId,
      runId,
      nodeId,
      spec.state,
      employeeId,
      USER_ID,
      JSON.stringify(snapshot),
      allocationId,
      `nr-${nodeRunId}`,
      slaAt,
      startedAt,
      finishedAt,
    ],
  );

  let leaseId: string | null = null;
  let leaseKey: string | null = null;
  let fencingToken: number | null = null;
  if (spec.leaseToken !== undefined) {
    leaseId = randomUUID();
    leaseKey = `node:${nodeRunId}`;
    fencingToken = spec.leaseToken;
    await query(
      `INSERT INTO "resource_lease"
         ("id","resource_key","holder_run_id","fencing_token","expires_at")
       VALUES ($1::uuid,$2,$3,$4,now() + ($5::int * interval '1 second'))`,
      [
        leaseId,
        leaseKey,
        nodeRunId,
        fencingToken,
        spec.leaseExpiresInSec ?? 1800,
      ],
    );
    await query(
      `INSERT INTO "resource_lease_counter" ("resource_key","last_token")
       VALUES ($1,$2)
       ON CONFLICT ("resource_key") DO UPDATE SET "last_token" = EXCLUDED."last_token"`,
      [leaseKey, fencingToken],
    );
  }

  let agentRunId: string | null = null;
  if (spec.agentRun !== false) {
    agentRunId = randomUUID();
    await query(
      `INSERT INTO "agent_run"
         ("id","node_run_id","work_item_id","employee_id","clone_id","attempt",
          "state","idempotency_key")
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,1,'running',$6)`,
      [
        agentRunId,
        nodeRunId,
        rootWorkItemId,
        employeeId,
        cloneId,
        `ar-${nodeRunId}`,
      ],
    );
  }

  return {
    nodeRunId,
    nodeId,
    state: spec.state,
    slice: spec.slice ?? null,
    leaseId,
    leaseKey,
    fencingToken,
    agentRunId,
  };
}
