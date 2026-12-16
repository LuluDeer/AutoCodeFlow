/**
 * R18 · 编排域三条用户可验收路径（L4 真浏览器）—— 夹具与**服务端事实**读取。
 *
 * 与 r16-stack.helper.ts 的分工：那边只负责「起真栈」（独立随机真 PG 库 + docker
 * Redis + 真 admin-api dist + 当前 src 的 vite 生产构建 + vite preview + Chromium）；
 * 这里只负责「造一条可被用户路径走到的数据链」与回读 PG 事实。
 *
 * 造数口径（逐条说明为什么这样造，避免被误读成 mock）：
 *   · 图 / 节点 / 边 / run / 预算四层链 / 预留：全部走**真 HTTP API**；
 *   · **escalated 节点行**与它的 resource_lease：本仓没有「把节点升级」的公开 API
 *     （升级由 reconciler 扫 SLA 过期后条件写，属 P4-D 的
 *     orchestration-sla-timeout.e2e-spec 覆盖范围），因此直连真 PG 插入——这与
 *     r16 里「非根 node_run 无建行 API，直连 PG 补行」是同一取舍，证据里注明；
 *   · employee_cost_event 是 reserve/settle 的只追加日志，写面只在工作项自动化里；
 *     本切片直连真 PG 插入两行（scope=run），用于验证**只读报表**是否如实展示，
 *     不触发工作项链路，避免污染对账口径。
 */
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';

import { apiCall, dbCount, dbQuery, type R16Stack } from './r16-stack.helper';
import type { Json } from './r13-evidence.helper';

export interface SeedIds {
  adminUserId: number;
  employeeId: string;
  graphId: string;
  /** run 级动作的那条 run（pause → resume → cancel）。 */
  runP: string;
  traceP: string;
  /** 升级处置的那条 run（三个 escalated 节点）。 */
  runE: string;
  traceE: string;
  nodeKeys: Record<'pA' | 'pB' | 'e1' | 'e2' | 'e3', string>;
  nodeIds: Record<'pA' | 'pB' | 'e1' | 'e2' | 'e3', string>;
  /** run P 的两个在途节点实例（pA 经 claim/start 持租约；pB 直连 PG 插入）。 */
  nodeRunP: { a: string; b: string };
  /** run E 的三个 escalated 节点实例，按处置动作命名。 */
  nodeRunE: { takeover: string; cancel: string; resume: string };
  allocChain: string[];
  allocRunP: string;
  allocRunE: string;
  costEventIds: string[];
}

const EMPTY = { adminUserId: 0 } as SeedIds;

export function emptySeed(): SeedIds {
  return {
    ...EMPTY,
    employeeId: '',
    graphId: '',
    runP: '',
    traceP: '',
    runE: '',
    traceE: '',
    nodeKeys: { pA: '', pB: '', e1: '', e2: '', e3: '' },
    nodeIds: { pA: '', pB: '', e1: '', e2: '', e3: '' },
    nodeRunP: { a: '', b: '' },
    nodeRunE: { takeover: '', cancel: '', resume: '' },
    allocChain: [],
    allocRunP: '',
    allocRunE: '',
    costEventIds: [],
  };
}

/** 预算四层链（employee → clone → work_item → run）：服务端要求父层级恰好高一级。 */
async function createAlloc(
  stack: R16Stack,
  request: APIRequestContext,
  token: string,
  fx: SeedIds,
  body: Json,
): Promise<string> {
  const alloc = await apiCall<{ id?: string }>(
    stack,
    request,
    'POST',
    '/employee-budget-allocations',
    token,
    { periodStart: new Date(Date.now() - 3_600_000).toISOString(), periodEnd: new Date(Date.now() + 86_400_000).toISOString(), ...body },
  );
  const id = String(alloc.body?.id ?? '');
  if (alloc.status !== 201 || !id) {
    throw new Error('预算分配失败 ' + JSON.stringify(body) + ' → HTTP ' + alloc.status + ' ' + JSON.stringify(alloc.raw).slice(0, 400));
  }
  fx.allocChain.push(id);
  return id;
}

export async function seedFixtures(
  stack: R16Stack,
  request: APIRequestContext,
  token: string,
  tag: string,
): Promise<SeedIds> {
  const fx = emptySeed();

  const profile = await apiCall<Json>(stack, request, 'GET', '/auth/profile', token);
  fx.adminUserId = Number(profile.body?.id ?? 0);

  const employee = await apiCall<{ id?: string }>(stack, request, 'POST', '/employees', token, {
    name: 'R18-l4-owner-' + tag,
    title: 'R18 编排域 L4 验收工位',
  });
  fx.employeeId = String(employee.body?.id ?? '');
  if (employee.status !== 201 || !fx.employeeId) throw new Error('造员工失败 HTTP ' + employee.status);

  const graph = await apiCall<{ id?: string }>(stack, request, 'POST', '/orchestration-graphs', token, {
    name: 'R18-l4-' + tag,
    version: 1,
    ownerEmployeeId: fx.employeeId,
    dedupeKey: 'r18-l4-graph-' + tag,
    spec: { source: 'r18-l4-e2e' },
  });
  fx.graphId = String(graph.body?.id ?? '');
  if (graph.status !== 201 || !fx.graphId) throw new Error('造图失败 HTTP ' + graph.status);

  for (const key of ['pA', 'pB', 'e1', 'e2', 'e3'] as const) {
    const nodeKey = 'r18-' + key + '-' + tag;
    const node = await apiCall<{ id?: string }>(
      stack,
      request,
      'POST',
      '/orchestration-graphs/' + fx.graphId + '/nodes',
      token,
      { nodeKey, nodeType: 'script', config: { marker: nodeKey }, maxAttempts: 3 },
    );
    fx.nodeKeys[key] = nodeKey;
    fx.nodeIds[key] = String(node.body?.id ?? '');
    if (node.status !== 201 || !fx.nodeIds[key]) throw new Error('造节点失败 ' + nodeKey + ' HTTP ' + node.status);
  }
  const edge = await apiCall<{ id?: string }>(
    stack,
    request,
    'POST',
    '/orchestration-graphs/' + fx.graphId + '/edges',
    token,
    { fromNodeId: fx.nodeIds.pA, toNodeId: fx.nodeIds.pB, branchKey: 'r18-e1-' + tag, condition: { stage: 'r18' } },
  );
  if (edge.status !== 201) throw new Error('造边失败 HTTP ' + edge.status);

  const startRun = async (suffix: string): Promise<{ id: string; traceId: string }> => {
    const traceId = 'r18-trace-' + suffix + '-' + tag;
    const run = await apiCall<{ id?: string; state?: string }>(
      stack,
      request,
      'POST',
      '/orchestration-graphs/' + fx.graphId + '/runs',
      token,
      {
        graphVersion: 1,
        rootWorkItemId: randomUUID(),
        idempotencyKey: 'r18-run-' + suffix + '-' + tag,
        traceId,
        contextSnapshot: { source: 'r18-l4-e2e' },
      },
    );
    const id = String(run.body?.id ?? '');
    if (run.status !== 201 || !id) throw new Error('startRun 失败 ' + suffix + ' HTTP ' + run.status);
    return { id, traceId };
  };
  const p = await startRun('p');
  const e = await startRun('e');
  fx.runP = p.id;
  fx.traceP = p.traceId;
  fx.runE = e.id;
  fx.traceE = e.traceId;

  const employeeAlloc = await createAlloc(stack, request, token, fx, {
    scope: 'employee',
    scopeId: fx.employeeId,
    amountRu: 5000,
  });
  const cloneAlloc = await createAlloc(stack, request, token, fx, {
    scope: 'clone',
    scopeId: randomUUID(),
    parentId: employeeAlloc,
    amountRu: 4000,
  });
  // 留量口径：reserve 的可用量 = amount - reserved - settled - Σ子分配 amount，
  // 因此每层都必须比下一层留出余量（clone 4000 > 两个 work_item 各 1500；
  // work_item 1500 > run 1000）。
  const workItemP = await createAlloc(stack, request, token, fx, {
    scope: 'work_item',
    scopeId: randomUUID(),
    parentId: cloneAlloc,
    amountRu: 1500,
  });
  const workItemE = await createAlloc(stack, request, token, fx, {
    scope: 'work_item',
    scopeId: randomUUID(),
    parentId: cloneAlloc,
    amountRu: 1500,
  });
  fx.allocRunP = await createAlloc(stack, request, token, fx, {
    scope: 'run',
    scopeId: fx.runP,
    parentId: workItemP,
    amountRu: 1000,
  });
  fx.allocRunE = await createAlloc(stack, request, token, fx, {
    scope: 'run',
    scopeId: fx.runE,
    parentId: workItemE,
    amountRu: 1000,
  });

  for (const [allocId, amount] of [[fx.allocRunP, 100], [fx.allocRunE, 60]] as const) {
    const reserve = await apiCall<{ reserved?: number }>(
      stack,
      request,
      'POST',
      '/employee-budget-allocations/' + allocId + '/reserve',
      token,
      { amountRu: amount },
    );
    if (reserve.status !== 200) {
      throw new Error('预算预留失败 ' + allocId + ' → HTTP ' + reserve.status + ' ' + JSON.stringify(reserve.raw).slice(0, 400));
    }
  }

  // run P 的根节点实例：真 claim + start（running，持租约）。
  const rootRow = (await apiCall<{ nodeRuns?: Json[] }>(stack, request, 'GET', '/orchestration-runs/' + fx.runP, token))
    .body?.nodeRuns?.[0];
  fx.nodeRunP.a = String(rootRow?.id ?? '');
  if (!fx.nodeRunP.a) throw new Error('run P 缺少根 node_run');
  // start 要求节点已挂在预算切片上（否则 409 ORCH_BUDGET_REQUIRED），所以先绑再 claim。
  await dbQuery(
    stack,
    'UPDATE "orchestration_node_run" SET "budget_allocation_id" = $1::uuid WHERE "id" = $2::uuid',
    [fx.allocRunP, fx.nodeRunP.a],
  );
  const claim = await apiCall<{ fencingToken?: number }>(
    stack,
    request,
    'POST',
    '/orchestration-node-runs/' + fx.nodeRunP.a + '/claim',
    token,
  );
  const fencingToken = Number(claim.body?.fencingToken ?? 0);
  if (claim.status !== 200 || !fencingToken) throw new Error('claim 失败 HTTP ' + claim.status);
  const start = await apiCall<{ state?: string }>(
    stack,
    request,
    'POST',
    '/orchestration-node-runs/' + fx.nodeRunP.a + '/start',
    token,
    { workItemId: randomUUID(), employeeId: fx.employeeId, fencingToken },
  );
  if (start.status !== 200 || start.body?.state !== 'running') {
    throw new Error('start 失败 HTTP ' + start.status + ' ' + JSON.stringify(start.raw).slice(0, 400));
  }

  // run P 的第二个在途实例 + run E 的三个 escalated 实例：直连真 PG。
  fx.nodeRunP.b = randomUUID();
  await dbQuery(
    stack,
    'INSERT INTO "orchestration_node_run" ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq","budget_allocation_id","dedupe_key") VALUES ($1::uuid,$2::uuid,$3::uuid,\'running\',1,$6::jsonb,0,$4::uuid,$5)',
    [fx.nodeRunP.b, fx.runP, fx.nodeIds.pB, fx.allocRunP, fx.runP + ':' + fx.nodeIds.pB + ':1', '{}'],
  );
  const slaAt = new Date(Date.now() - 15 * 60_000);
  const breachedAt = new Date(Date.now() - 14 * 60_000);
  const escalated: Array<[keyof SeedIds['nodeRunE'], keyof SeedIds['nodeIds']]> = [
    ['takeover', 'e1'],
    ['cancel', 'e2'],
    ['resume', 'e3'],
  ];
  for (const [slot, nodeSlot] of escalated) {
    const id = randomUUID();
    fx.nodeRunE[slot] = id;
    await dbQuery(
      stack,
      // assigned_employee_id 刻意留空：处置成 queued 后真栈的 dispatch cron 会按
      // employee_missing 跳过，避免没有执行器的合成实例在 3 秒内被派发成 failed。
      'INSERT INTO "orchestration_node_run" ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq","budget_allocation_id","dedupe_key","sla_at","result") VALUES ($1::uuid,$2::uuid,$3::uuid,\'escalated\',1,$4::jsonb,0,$5::uuid,$6,$7::timestamptz,$8::jsonb)',
      [
        id,
        fx.runE,
        fx.nodeIds[nodeSlot],
        JSON.stringify({ forkBudgetRu: '5' }),
        fx.allocRunE,
        fx.runE + ':' + fx.nodeIds[nodeSlot] + ':1',
        slaAt,
        JSON.stringify({ slaBreachedAt: breachedAt.toISOString() }),
      ],
    );
    await dbQuery(
      stack,
      'INSERT INTO "resource_lease" ("id","resource_key","holder_run_id","mode","fencing_token","expires_at") VALUES ($1::uuid,$2,$3::text,\'exclusive\',7, now() + interval \'300 seconds\')',
      [randomUUID(), 'node:' + id, id],
    );
  }
  // resume 处置要求 run 仍可派发（created/running）；startRun 落 created，这里置 running。
  await dbQuery(stack, 'UPDATE "orchestration_run" SET "state" = \'running\' WHERE "id" = $1::uuid', [fx.runE]);

  for (const amount of [12.5, 7.5]) {
    const rows = await dbQuery<{ id: string }>(
      stack,
      'INSERT INTO "employee_cost_event" ("scope","scope_id","work_item_id","amount_ru","created_at") VALUES (\'run\',$1::uuid,NULL,$2,now()) RETURNING "id"',
      [fx.runE, amount],
    );
    fx.costEventIds.push(String(rows[0]?.id ?? ''));
  }
  return fx;
}

/** 在同一快照中核对 run 状态、完成时间和 graph.end 条数。 */
export async function readRun(stack: R16Stack, runId: string) {
  const rows = await dbQuery<{ state: string; finished: string | null; graphEnd: number }>(
    stack,
    `SELECT r."state", r."finished_at"::text AS "finished",
            (SELECT count(*)::int FROM "orchestration_trace_span"
              WHERE "run_id" = r."id" AND "kind" = 'graph.end') AS "graphEnd"
       FROM "orchestration_run" r WHERE r."id" = $1::uuid`,
    [runId],
  );
  return rows[0] ?? null;
}

/** 某 run 下全部 node_run 的 (state, sla_at 是否为空, 租约数)。 */
export async function readNodeRuns(stack: R16Stack, runId: string): Promise<Array<{ id: string; state: string; sla_at: string | null; leases: number; budget: string | null }>> {
  return dbQuery(
    stack,
    'SELECT n."id", n."state", n."sla_at"::text AS "sla_at", n."budget_allocation_id"::text AS "budget", ' +
      '(SELECT count(*)::int FROM "resource_lease" l WHERE l."resource_key" = \'node:\' || n."id") AS "leases" ' +
      'FROM "orchestration_node_run" n WHERE n."run_id" = $1::uuid ORDER BY n."dedupe_key"',
    [runId],
  );
}

export async function readInterventions(stack: R16Stack, runIds: string[]): Promise<Array<{ action: string; before: string; after: string; reason: string; node_run_id: string }>> {
  return dbQuery(
    stack,
    'SELECT "action","before_state" AS "before","after_state" AS "after","reason","node_run_id" FROM "orchestration_intervention" WHERE "run_id" = ANY($1::uuid[]) ORDER BY "created_at"',
    [runIds],
  );
}

export async function readDispositionSpans(stack: R16Stack, traceIds: string[]): Promise<Array<{ kind: string; event: string | null; action: string | null }>> {
  return dbQuery(
    stack,
    'SELECT "kind", "payload"->>\'event\' AS "event", "payload"->>\'action\' AS "action" FROM "orchestration_trace_span" WHERE "trace_id" = ANY($1::text[]) AND "payload"->>\'event\' = \'node.escalation_disposed\' ORDER BY "started_at"',
    [traceIds],
  );
}

export async function readReserved(stack: R16Stack, allocId: string): Promise<{ reserved: number; settled: number } | null> {
  const rows = await dbQuery<{ reserved: string; settled: string }>(
    stack,
    'SELECT "reserved"::text AS "reserved","settled"::text AS "settled" FROM "budget_allocation" WHERE "id" = $1::uuid',
    [allocId],
  );
  const row = rows[0];
  return row ? { reserved: Number(row.reserved), settled: Number(row.settled) } : null;
}

export async function countLease(stack: R16Stack, nodeRunId: string): Promise<number> {
  return dbCount(stack, 'SELECT count(*)::int AS "n" FROM "resource_lease" WHERE "resource_key" = $1', ['node:' + nodeRunId]);
}

export async function cleanupFixtures(stack: R16Stack, fx: SeedIds): Promise<{ steps: Json[]; residue: Json; allZero: boolean }> {
  const steps: Json[] = [];
  const exec = async (label: string, sql: string, params: unknown[]) => {
    try {
      await dbQuery(stack, sql, params);
      steps.push({ label, ok: true });
    } catch (error) {
      steps.push({ label, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  };
  const pairs = [
    [fx.runP, fx.traceP],
    [fx.runE, fx.traceE],
  ].filter(([runId]) => !!runId);
  const runs = pairs.map(([runId]) => runId);
  const nodeRuns = Object.values(fx.nodeRunP).concat(Object.values(fx.nodeRunE)).filter(Boolean);
  for (const [runId, traceId] of pairs) {
    // span 必须先删：orchestration_trace_span.run_id 指向 orchestration_run，
    // 顺序反了会让 run 的 DELETE 被 FK 拦下，graph 也就删不掉。
    await exec('orchestration_trace_span', 'DELETE FROM "orchestration_trace_span" WHERE "trace_id" = $1', [traceId]);
    await exec('merge_decision', 'DELETE FROM "merge_decision" WHERE "run_id" = $1::uuid', [runId]);
    await exec('orchestration_intervention', 'DELETE FROM "orchestration_intervention" WHERE "run_id" = $1::uuid', [runId]);
    await exec('agent_checkpoint', 'DELETE FROM "agent_checkpoint" WHERE "node_run_id" IN (SELECT "id" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid)', [runId]);
    await exec('agent_run', 'DELETE FROM "agent_run" WHERE "node_run_id" IN (SELECT "id" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid)', [runId]);
    await exec('orchestration_node_run', 'DELETE FROM "orchestration_node_run" WHERE "run_id" = $1::uuid', [runId]);
    await exec('orchestration_run', 'DELETE FROM "orchestration_run" WHERE "id" = $1::uuid', [runId]);
  }
  if (fx.graphId) {
    await exec('orchestration_edge', 'DELETE FROM "orchestration_edge" WHERE "graph_id" = $1::uuid', [fx.graphId]);
    await exec('orchestration_node', 'DELETE FROM "orchestration_node" WHERE "graph_id" = $1::uuid', [fx.graphId]);
    await exec('orchestration_graph', 'DELETE FROM "orchestration_graph" WHERE "id" = $1::uuid', [fx.graphId]);
  }
  if (fx.costEventIds.length) {
    await exec('employee_cost_event', 'DELETE FROM "employee_cost_event" WHERE "id" = ANY($1::uuid[])', [fx.costEventIds]);
  }
  if (nodeRuns.length) {
    await exec('resource_lease', 'DELETE FROM "resource_lease" WHERE "resource_key" = ANY($1::text[])', [nodeRuns.map((id) => 'node:' + id)]);
    await exec('resource_lease_counter', 'DELETE FROM "resource_lease_counter" WHERE "resource_key" = ANY($1::text[])', [nodeRuns.map((id) => 'node:' + id)]);
  }
  if (fx.allocChain.length) {
    await exec('budget_allocation(chain)', 'DELETE FROM "budget_allocation" WHERE "id" = ANY($1::uuid[])', [fx.allocChain]);
  }
  if (fx.employeeId) await exec('employee', 'DELETE FROM "employee" WHERE "id" = $1::uuid', [fx.employeeId]);

  const residue: Json = {};
  const count = async (label: string, sql: string, params: unknown[]) => {
    try {
      residue[label] = await dbCount(stack, sql, params);
    } catch (error) {
      residue[label] = 'error: ' + (error instanceof Error ? error.message : String(error));
    }
  };
  await count('orchestration_graph', 'SELECT count(*)::int AS "n" FROM "orchestration_graph" WHERE "id" = $1::uuid', [fx.graphId || null]);
  await count('orchestration_node_run', 'SELECT count(*)::int AS "n" FROM "orchestration_node_run" WHERE "run_id" = ANY($1::uuid[])', [runs]);
  await count('orchestration_intervention', 'SELECT count(*)::int AS "n" FROM "orchestration_intervention" WHERE "run_id" = ANY($1::uuid[])', [runs]);
  await count('orchestration_trace_span', 'SELECT count(*)::int AS "n" FROM "orchestration_trace_span" WHERE "trace_id" = ANY($1::text[])', [[fx.traceP, fx.traceE].filter(Boolean)]);
  await count('resource_lease', 'SELECT count(*)::int AS "n" FROM "resource_lease" WHERE "resource_key" = ANY($1::text[])', [nodeRuns.map((id) => 'node:' + id)]);
  await count('budget_allocation', 'SELECT count(*)::int AS "n" FROM "budget_allocation" WHERE "id" = ANY($1::uuid[])', [fx.allocChain]);
  await count('employee_cost_event', 'SELECT count(*)::int AS "n" FROM "employee_cost_event" WHERE "scope_id" = $1::uuid', [fx.runE || null]);
  await count('employee', 'SELECT count(*)::int AS "n" FROM "employee" WHERE "id" = $1::uuid', [fx.employeeId || null]);
  const allZero = Object.values(residue).every((value) => Number(value) === 0);
  return { steps, residue, allZero };
}
