/**
 * R18 · 闸门节点（human_approval / wait_event）人工操作面 —— L4 真浏览器验收夹具。
 *
 * 与 e2e/r18-l4.helper.ts 的分工：那边造「run 级动作 / 升级处置」的数据链；这边只造
 * 两类闸门节点的**等待事实**，让真浏览器里的「批准 / 拒绝 / 上报事件」有东西可点、
 * 有真 PG 事实可断言。
 *
 * 造数口径（逐条说明为什么这样造，避免被误读成 mock）：
 *   · 员工 / 图 / 节点（`nodeType` + `config`）/ run / 预算四层链 / 预留 / 非授权
 *     USER 账号：全部走**真 HTTP API**；
 *   · 「实例 running + 审批单 + await_approval 检查点 + 租约 + agent_run」是本仓
 *     dispatch 路径的产物：本机不跑 executor，没有真实执行器把闸门节点派发起来，
 *     故这四类行直连真 PG 写入，**行形状逐字照抄** `HumanApprovalTransportAdapter`
 *     / `WaitEventTransportAdapter` 注册路径写的列与 JSON（`employee_decision` 的
 *     `options` / `needs_human` / `subject_id=<nodeRunId>:a<attempt>`、
 *     `agent_checkpoint.cursor` 的 `approvalKey` / `eventKey`、
 *     `resource_lease` 的 `holder_run_id` + `fencing_token`）；
 *   · 之后的「批准 / 拒绝 / 上报事件」全部走**真 HTTP + 真点击**，副作用（节点终态、
 *     审批单 `applied`、预算 settle/release、租约释放、`node.end` span / 终态检查点）
 *     由真服务端写。
 */
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';

import { apiCall, dbCount, dbQuery, type R16Stack } from './r16-stack.helper';
import { readRun } from './r18-l4.helper';
import type { Json } from './r13-evidence.helper';

export type GateScenarioKey = 'allow' | 'deny' | 'event' | 'red';

/** 一条闸门场景：图 / 节点 / run / 实例 / 审批单 / run 预算切片。 */
export interface GateScenario {
  key: GateScenarioKey;
  graphId: string;
  nodeId: string;
  nodeKey: string;
  nodeType: 'human_approval' | 'wait_event';
  runId: string;
  traceId: string;
  nodeRunId: string;
  agentRunId: string;
  /** wait_event 没有审批单：空串。 */
  ticketId: string;
  /** run 作用域的预算切片（结算 / 退回都打在它上面）。 */
  allocRunId: string;
  /** wait_event 登记的等待事件键；human_approval 为 null。 */
  registeredEventKey: string | null;
  /** 审批单是否红档（needs_human=true）。 */
  redGrade: boolean;
}

export interface GateSeed {
  tag: string;
  employeeId: string;
  /** 非授权 USER（role=user）账号。 */
  userAccount: { id: number; username: string; password: string };
  /** 预算分配：创建顺序（employee → clone → work_item → run），删除时倒序。 */
  allocChain: string[];
  scenarios: Record<GateScenarioKey, GateScenario>;
}

export interface GateFacts {
  node: {
    id: string;
    state: string;
    attempt: number;
    result: Json | null;
    checkpointSeq: number;
    slaAt: string | null;
    finished: string | null;
    budget: string | null;
  } | null;
  agentRun: { state: string; errorCode: string | null; output: Json | null } | null;
  ticket: {
    id: string;
    status: string;
    chosen: string | null;
    rationale: string | null;
    decidedBy: string | null;
    needsHuman: boolean;
  } | null;
  leaseCount: number;
  checkpointKinds: string[];
  spanKinds: string[];
  allocation: { reserved: number; settled: number; available: number } | null;
}

/** 四层预算链：employee → clone → work_item → run（服务端要求父层级恰好高一级）。 */
async function createAlloc(
  stack: R16Stack,
  request: APIRequestContext,
  token: string,
  seed: GateSeed,
  body: Json,
): Promise<string> {
  const alloc = await apiCall<{ id?: string }>(stack, request, 'POST', '/employee-budget-allocations', token, {
    periodStart: new Date(Date.now() - 3_600_000).toISOString(),
    periodEnd: new Date(Date.now() + 86_400_000).toISOString(),
    ...body,
  });
  const id = String(alloc.body?.id ?? '');
  if (alloc.status !== 201 || !id) {
    throw new Error('预算分配失败 ' + JSON.stringify(body) + ' → HTTP ' + alloc.status + ' ' + JSON.stringify(alloc.raw).slice(0, 400));
  }
  seed.allocChain.push(id);
  return id;
}

/** 节点配置：slaMs 是闸门「有期限」的唯一来源（没有期限的闸门会被判死）。 */
const SLA_MS = 45 * 60_000;

const SCENARIO_SPECS: Array<{
  key: GateScenarioKey;
  nodeType: 'human_approval' | 'wait_event';
  config: Json;
  redGrade: boolean;
  registeredEventKey: string | null;
}> = [
  {
    key: 'allow',
    nodeType: 'human_approval',
    config: { question: '是否放行 R18 闸门节点（批准场景）', slaMs: SLA_MS, policyVersion: 'r18-gate-l4' },
    redGrade: false,
    registeredEventKey: null,
  },
  {
    key: 'deny',
    nodeType: 'human_approval',
    config: { question: '是否放行 R18 闸门节点（拒绝场景）', slaMs: SLA_MS },
    redGrade: false,
    registeredEventKey: null,
  },
  {
    key: 'event',
    nodeType: 'wait_event',
    config: { eventKey: 'order.paid', slaMs: SLA_MS },
    redGrade: false,
    registeredEventKey: 'order.paid',
  },
  {
    key: 'red',
    nodeType: 'human_approval',
    config: { question: '红档上线是否放行（needsHuman）', needsHuman: true, slaMs: SLA_MS },
    redGrade: true,
    registeredEventKey: null,
  },
];

export function emptyGateScenario(key: GateScenarioKey, nodeType: 'human_approval' | 'wait_event'): GateScenario {
  return {
    key,
    graphId: '',
    nodeId: '',
    nodeKey: '',
    nodeType,
    runId: '',
    traceId: '',
    nodeRunId: '',
    agentRunId: '',
    ticketId: '',
    allocRunId: '',
    registeredEventKey: null,
    redGrade: false,
  };
}

export function emptyGateSeed(): GateSeed {
  return {
    tag: '',
    employeeId: '',
    userAccount: { id: 0, username: '', password: '' },
    allocChain: [],
    scenarios: {
      allow: emptyGateScenario('allow', 'human_approval'),
      deny: emptyGateScenario('deny', 'human_approval'),
      event: emptyGateScenario('event', 'wait_event'),
      red: emptyGateScenario('red', 'human_approval'),
    },
  };
}

/**
 * 写「等待事实」：running 实例 + agent_run + 租约 + 审批单 + await_approval 检查点。
 * 列与 JSON 形状照抄两条注册路径（见文件头），一处不缺以免验收对象变成「我手编的假象」。
 */
async function insertGateFacts(stack: R16Stack, scenario: GateScenario, employeeId: string, question: string): Promise<void> {
  const approvalKey = 'gate:' + scenario.nodeType + ':' + scenario.nodeRunId + ':1';
  await dbQuery(
    stack,
    `UPDATE "orchestration_node_run"
        SET "state" = 'running', "attempt" = 1, "started_at" = now(),
            "sla_at" = now() + interval '40 minutes',
            "budget_allocation_id" = $2::uuid, "input_snapshot" = '{}'::jsonb,
            "checkpoint_seq" = 1
      WHERE "id" = $1::uuid`,
    [scenario.nodeRunId, scenario.allocRunId],
  );
  scenario.agentRunId = randomUUID();
  await dbQuery(
    stack,
    `INSERT INTO "agent_run"
       ("id","node_run_id","work_item_id","employee_id","attempt","state","idempotency_key","input_snapshot")
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,1,'running',$5,'{}'::jsonb)`,
    [scenario.agentRunId, scenario.nodeRunId, randomUUID(), employeeId, 'r18-gate-agent-run:' + scenario.agentRunId],
  );
  await dbQuery(
    stack,
    `INSERT INTO "resource_lease" ("id","resource_key","holder_run_id","mode","fencing_token","expires_at")
     VALUES ($1::uuid,$2,$3::text,'exclusive',7, now() + interval '300 seconds')`,
    [randomUUID(), 'node:' + scenario.nodeRunId, scenario.nodeRunId],
  );

  if (scenario.nodeType === 'human_approval') {
    const options = [
      { key: 'allow', label: '批准放行', impact: '节点 succeeded 并放行下游；预算满额结算、租约释放' },
      { key: 'deny', label: '拒绝', impact: '节点 failed 终止该分支；预算退回预留、租约释放' },
    ];
    const rows = await dbQuery<{ id: string }>(
      stack,
      `INSERT INTO "employee_decision"
         ("employee_id","clone_id","thread_id","kind","subject_type","subject_id",
          "question","options","status","needs_human","sla_at","policy_version")
       VALUES ($1::uuid,NULL,NULL,'strategy','orchestration_node_run',$2,$3,$4::jsonb,'proposed',$5,
               now() + interval '40 minutes',$6)
       RETURNING "id"`,
      [employeeId, scenario.nodeRunId + ':a1', question, JSON.stringify(options), scenario.redGrade, 'r18-gate-l4'],
    );
    scenario.ticketId = String(rows[0]?.id ?? '');
    if (!scenario.ticketId) throw new Error('审批单插入失败 ' + scenario.nodeRunId);
    await dbQuery(
      stack,
      `INSERT INTO "agent_checkpoint"
         ("id","run_id","node_run_id","seq","attempt","kind","cursor","payload",
          "event_seq","lease_fencing_token","budget_reserved_ru")
       VALUES ($1::uuid,$2::uuid,$3::uuid,1,1,'await_approval',$4::jsonb,$5::jsonb,NULL,7,NULL)`,
      [
        randomUUID(),
        scenario.agentRunId,
        scenario.nodeRunId,
        JSON.stringify({ approvalKey, slaAt: new Date(Date.now() + 40 * 60_000).toISOString(), decisionId: scenario.ticketId }),
        JSON.stringify({
          gate: 'human_approval',
          question,
          redGrade: scenario.redGrade,
          options: ['allow', 'deny'],
          slaAt: new Date(Date.now() + 40 * 60_000).toISOString(),
        }),
      ],
    );
    return;
  }

  await dbQuery(
    stack,
    `INSERT INTO "agent_checkpoint"
       ("id","run_id","node_run_id","seq","attempt","kind","cursor","payload",
        "event_seq","lease_fencing_token","budget_reserved_ru")
     VALUES ($1::uuid,$2::uuid,$3::uuid,1,1,'await_approval',$4::jsonb,$5::jsonb,NULL,7,NULL)`,
    [
      randomUUID(),
      scenario.agentRunId,
      scenario.nodeRunId,
      JSON.stringify({
        approvalKey,
        slaAt: new Date(Date.now() + 40 * 60_000).toISOString(),
        eventKey: scenario.registeredEventKey,
      }),
      JSON.stringify({
        gate: 'wait_event',
        eventKey: scenario.registeredEventKey,
        slaAt: new Date(Date.now() + 40 * 60_000).toISOString(),
        nodeKey: scenario.nodeKey,
      }),
    ],
  );
}

/**
 * 造一整套夹具：1 个员工 + 4 个单节点图（批准 / 拒绝 / 事件 / 红档）+ 4 条 run +
 * 每条 run 一份预算切片（预留 100 RU）+ 4 个运行中闸门实例 + 1 个 role=user 账号。
 */
export async function seedGateFixtures(
  stack: R16Stack,
  request: APIRequestContext,
  token: string,
  tag: string,
): Promise<GateSeed> {
  const seed = emptyGateSeed();
  seed.tag = tag;

  const employee = await apiCall<{ id?: string }>(stack, request, 'POST', '/employees', token, {
    name: 'R18-gate-owner-' + tag,
    title: 'R18 闸门人工操作面 L4 验收工位',
  });
  seed.employeeId = String(employee.body?.id ?? '');
  if (employee.status !== 201 || !seed.employeeId) throw new Error('造员工失败 HTTP ' + employee.status);

  // 员工 10000 > clone 8000 > 四个 work_item 各 1500 > 每条 run 1000：每层都留余量。
  const employeeAlloc = await createAlloc(stack, request, token, seed, { scope: 'employee', scopeId: seed.employeeId, amountRu: 10000 });
  const cloneAlloc = await createAlloc(stack, request, token, seed, {
    scope: 'clone',
    scopeId: randomUUID(),
    parentId: employeeAlloc,
    amountRu: 8000,
  });

  for (const spec of SCENARIO_SPECS) {
    const scenario = seed.scenarios[spec.key];
    scenario.nodeType = spec.nodeType;
    scenario.redGrade = spec.redGrade;
    scenario.registeredEventKey = spec.registeredEventKey;

    const graph = await apiCall<{ id?: string }>(stack, request, 'POST', '/orchestration-graphs', token, {
      name: 'R18-gate-' + spec.key + '-' + tag,
      version: 1,
      ownerEmployeeId: seed.employeeId,
      dedupeKey: 'r18-gate-graph-' + spec.key + '-' + tag,
      spec: { source: 'r18-gate-l4-e2e', scenario: spec.key },
    });
    scenario.graphId = String(graph.body?.id ?? '');
    if (graph.status !== 201 || !scenario.graphId) throw new Error('造图失败 ' + spec.key + ' HTTP ' + graph.status);

    scenario.nodeKey = 'r18-gate-' + spec.key + '-' + tag;
    const node = await apiCall<{ id?: string }>(
      stack,
      request,
      'POST',
      '/orchestration-graphs/' + scenario.graphId + '/nodes',
      token,
      { nodeKey: scenario.nodeKey, nodeType: spec.nodeType, config: spec.config, slaMs: SLA_MS, maxAttempts: 3 },
    );
    scenario.nodeId = String(node.body?.id ?? '');
    if (node.status !== 201 || !scenario.nodeId) {
      throw new Error('造节点失败 ' + scenario.nodeKey + ' → HTTP ' + node.status + ' ' + JSON.stringify(node.raw).slice(0, 300));
    }

    scenario.traceId = 'r18-gate-trace-' + spec.key + '-' + tag;
    const run = await apiCall<{ id?: string }>(
      stack,
      request,
      'POST',
      '/orchestration-graphs/' + scenario.graphId + '/runs',
      token,
      {
        graphVersion: 1,
        rootWorkItemId: randomUUID(),
        idempotencyKey: 'r18-gate-run-' + spec.key + '-' + tag,
        traceId: scenario.traceId,
        contextSnapshot: { source: 'r18-gate-l4-e2e', scenario: spec.key },
      },
    );
    scenario.runId = String(run.body?.id ?? '');
    if (run.status !== 201 || !scenario.runId) throw new Error('造 run 失败 ' + spec.key + ' HTTP ' + run.status);

    // 单节点图 ⇒ 根实例就是这颗闸门节点（startRun 的根选择规则）。
    const detail = await apiCall<{ nodeRuns?: Json[]; state?: string }>(
      stack,
      request,
      'GET',
      '/orchestration-runs/' + scenario.runId,
      token,
    );
    const root = (detail.body?.nodeRuns ?? [])[0] as Json | undefined;
    scenario.nodeRunId = String(root?.id ?? '');
    if (!scenario.nodeRunId) throw new Error('run 缺少根 node_run ' + spec.key);
    if (String(root?.nodeId ?? '') !== scenario.nodeId) {
      throw new Error('根实例不是闸门节点 ' + spec.key + '：node_run.node_id=' + String(root?.nodeId));
    }
    // run 置 running：闸门节点是 run 的根，验收的是「在等」而不是「还没启动」。
    await dbQuery(stack, `UPDATE "orchestration_run" SET "state" = 'running' WHERE "id" = $1::uuid`, [scenario.runId]);

    const workItemAlloc = await createAlloc(stack, request, token, seed, {
      scope: 'work_item',
      scopeId: randomUUID(),
      parentId: cloneAlloc,
      amountRu: 1500,
    });
    scenario.allocRunId = await createAlloc(stack, request, token, seed, {
      scope: 'run',
      scopeId: scenario.runId,
      parentId: workItemAlloc,
      amountRu: 1000,
    });
    const reserve = await apiCall<{ reserved?: number }>(
      stack,
      request,
      'POST',
      '/employee-budget-allocations/' + scenario.allocRunId + '/reserve',
      token,
      { amountRu: 100 },
    );
    if (reserve.status !== 200) {
      throw new Error('预算预留失败 ' + spec.key + ' → HTTP ' + reserve.status + ' ' + JSON.stringify(reserve.raw).slice(0, 300));
    }

    const question = typeof spec.config.question === 'string' ? spec.config.question : '是否批准该编排节点继续执行？';
    await insertGateFacts(stack, scenario, seed.employeeId, question);
  }

  seed.userAccount.username = 'r18-gate-user-' + tag;
  seed.userAccount.password = 'Acf!8' + randomUUID().replace(/-/g, '').slice(0, 16) + 'Aa';
  const user = await apiCall<{ id?: number }>(stack, request, 'POST', '/users', token, {
    username: seed.userAccount.username,
    email: 'r18-gate-' + tag + '@example.invalid',
    password: seed.userAccount.password,
    role: 'user',
  });
  seed.userAccount.id = Number(user.body?.id ?? 0);
  if (user.status !== 201 || seed.userAccount.id <= 0) {
    throw new Error('造非授权 USER 失败 HTTP ' + user.status + ' ' + JSON.stringify(user.raw).slice(0, 300));
  }

  return seed;
}

/** 服务端事实回读（真 PG）：节点 / 审批单 / agent_run / 租约 / 检查点 / span / 预算。 */
export async function readGateFacts(stack: R16Stack, scenario: GateScenario): Promise<GateFacts> {
  const nodeRows = await dbQuery<Json>(
    stack,
    `SELECT "id","state","attempt","result","checkpoint_seq" AS "checkpointSeq","sla_at"::text AS "slaAt",
            "finished_at"::text AS "finished","budget_allocation_id"::text AS "budget"
       FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
    [scenario.nodeRunId],
  );
  const agentRows = await dbQuery<Json>(
    stack,
    `SELECT "state","error_code" AS "errorCode","output" FROM "agent_run" WHERE "node_run_id" = $1::uuid ORDER BY "attempt"`,
    [scenario.nodeRunId],
  );
  const ticketRows = scenario.ticketId
    ? await dbQuery<Json>(
        stack,
        `SELECT "id","status","chosen","rationale","decided_by" AS "decidedBy","needs_human" AS "needsHuman"
           FROM "employee_decision" WHERE "id" = $1::uuid`,
        [scenario.ticketId],
      )
    : [];
  const checkpointKinds = await dbQuery<{ kind: string }>(
    stack,
    `SELECT "kind" FROM "agent_checkpoint" WHERE "node_run_id" = $1::uuid ORDER BY "seq"`,
    [scenario.nodeRunId],
  );
  const spanKinds = await dbQuery<{ kind: string }>(
    stack,
    `SELECT "kind" FROM "orchestration_trace_span" WHERE "node_run_id" = $1::uuid ORDER BY "started_at","id"`,
    [scenario.nodeRunId],
  );
  // 夹具中 run 是预算链的叶子，无下级分配。
  const allocRows = await dbQuery<{ reserved: string; settled: string; available: string }>(
    stack,
    `SELECT "reserved", "settled", ("amount_ru" - "reserved" - "settled") AS "available"
       FROM "budget_allocation" WHERE "id" = $1::uuid`,
    [scenario.allocRunId],
  );
  const node = nodeRows[0] ?? null;
  return {
    node: node
      ? {
          id: String(node.id),
          state: String(node.state),
          attempt: Number(node.attempt),
          result: (node.result ?? null) as Json | null,
          checkpointSeq: Number(node.checkpointSeq ?? 0),
          slaAt: node.slaAt === null || node.slaAt === undefined ? null : String(node.slaAt),
          finished: node.finished === null || node.finished === undefined ? null : String(node.finished),
          budget: node.budget === null || node.budget === undefined ? null : String(node.budget),
        }
      : null,
    agentRun: agentRows[0]
      ? { state: String(agentRows[0].state), errorCode: agentRows[0].errorCode ?? null, output: (agentRows[0].output ?? null) as Json | null }
      : null,
    ticket: ticketRows[0]
      ? {
          id: String(ticketRows[0].id),
          status: String(ticketRows[0].status),
          chosen: ticketRows[0].chosen ?? null,
          rationale: ticketRows[0].rationale ?? null,
          decidedBy: ticketRows[0].decidedBy ?? null,
          needsHuman: Boolean(ticketRows[0].needsHuman),
        }
      : null,
    leaseCount: await dbCount(stack, `SELECT count(*)::int AS "n" FROM "resource_lease" WHERE "resource_key" = $1`, [
      'node:' + scenario.nodeRunId,
    ]),
    checkpointKinds: checkpointKinds.map((row) => String(row.kind)),
    spanKinds: spanKinds.map((row) => String(row.kind)),
    allocation: allocRows[0] ? {
      reserved: Number(allocRows[0].reserved),
      settled: Number(allocRows[0].settled),
      available: Number(allocRows[0].available),
    } : null,
  };
}

/** 闸门夹具已建好 run；缺行时直接报出实例 ID。 */
export async function readRunFacts(stack: R16Stack, runId: string) {
  const row = await readRun(stack, runId);
  if (!row) throw new Error('缺少运行实例 ' + runId);
  return { state: row.state, finishedAt: row.finished, graphEnd: row.graphEnd };
}

/** 清理 + 零残留复查（删除顺序按 FK 依赖：span / 检查点 / 审批单 / agent_run → 实例 → run → 图）。 */
export async function cleanupGateSeed(
  stack: R16Stack,
  seed: GateSeed,
): Promise<{ steps: Json[]; residue: Json; allZero: boolean }> {
  const steps: Json[] = [];
  const exec = async (label: string, sql: string, params: unknown[]) => {
    try {
      await dbQuery(stack, sql, params);
      steps.push({ label, ok: true });
    } catch (error) {
      steps.push({ label, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  };
  const scenarios = Object.values(seed.scenarios);
  const nodeRunIds = scenarios.map((scenario) => scenario.nodeRunId).filter(Boolean);
  const runIds = scenarios.map((scenario) => scenario.runId).filter(Boolean);
  const traceIds = scenarios.map((scenario) => scenario.traceId).filter(Boolean);
  const ticketIds = scenarios.map((scenario) => scenario.ticketId).filter(Boolean);

  if (traceIds.length) await exec('orchestration_trace_span', `DELETE FROM "orchestration_trace_span" WHERE "trace_id" = ANY($1::text[])`, [traceIds]);
  if (runIds.length) await exec('orchestration_intervention', `DELETE FROM "orchestration_intervention" WHERE "run_id" = ANY($1::uuid[])`, [runIds]);
  if (nodeRunIds.length) {
    await exec('agent_checkpoint', `DELETE FROM "agent_checkpoint" WHERE "node_run_id" = ANY($1::uuid[])`, [nodeRunIds]);
    await exec('agent_run', `DELETE FROM "agent_run" WHERE "node_run_id" = ANY($1::uuid[])`, [nodeRunIds]);
  }
  if (ticketIds.length) await exec('employee_decision', `DELETE FROM "employee_decision" WHERE "id" = ANY($1::uuid[])`, [ticketIds]);
  if (nodeRunIds.length) {
    await exec('resource_lease', `DELETE FROM "resource_lease" WHERE "resource_key" = ANY($1::text[])`, [nodeRunIds.map((id) => 'node:' + id)]);
    await exec('resource_lease_counter', `DELETE FROM "resource_lease_counter" WHERE "resource_key" = ANY($1::text[])`, [nodeRunIds.map((id) => 'node:' + id)]);
    await exec('orchestration_node_run', `DELETE FROM "orchestration_node_run" WHERE "id" = ANY($1::uuid[])`, [nodeRunIds]);
  }
  if (runIds.length) await exec('orchestration_run', `DELETE FROM "orchestration_run" WHERE "id" = ANY($1::uuid[])`, [runIds]);
  for (const scenario of scenarios) {
    if (!scenario.graphId) continue;
    await exec('orchestration_edge:' + scenario.key, `DELETE FROM "orchestration_edge" WHERE "graph_id" = $1::uuid`, [scenario.graphId]);
    await exec('orchestration_node:' + scenario.key, `DELETE FROM "orchestration_node" WHERE "graph_id" = $1::uuid`, [scenario.graphId]);
    await exec('orchestration_graph:' + scenario.key, `DELETE FROM "orchestration_graph" WHERE "id" = $1::uuid`, [scenario.graphId]);
  }
  // 预算链倒序删（叶 → 根），否则子行还引用父行。
  for (const allocId of [...seed.allocChain].reverse()) {
    await exec('budget_allocation:' + allocId.slice(0, 8), `DELETE FROM "budget_allocation" WHERE "id" = $1::uuid`, [allocId]);
  }
  if (seed.userAccount.id) await exec('users', `DELETE FROM "users" WHERE "id" = $1`, [seed.userAccount.id]);
  if (seed.employeeId) await exec('employee', `DELETE FROM "employee" WHERE "id" = $1::uuid`, [seed.employeeId]);

  const residue: Json = {};
  const count = async (label: string, sql: string, params: unknown[]) => {
    try {
      residue[label] = await dbCount(stack, sql, params);
    } catch (error) {
      residue[label] = 'error: ' + (error instanceof Error ? error.message : String(error));
    }
  };
  await count('orchestration_graph', `SELECT count(*)::int AS "n" FROM "orchestration_graph" WHERE "id" = ANY($1::uuid[])`, [scenarios.map((s) => s.graphId || null)]);
  await count('orchestration_intervention', `SELECT count(*)::int AS "n" FROM "orchestration_intervention" WHERE "run_id" = ANY($1::uuid[])`, [runIds]);
  await count('orchestration_run', `SELECT count(*)::int AS "n" FROM "orchestration_run" WHERE "id" = ANY($1::uuid[])`, [runIds]);
  await count('orchestration_node_run', `SELECT count(*)::int AS "n" FROM "orchestration_node_run" WHERE "id" = ANY($1::uuid[])`, [nodeRunIds.length ? nodeRunIds : [null]]);
  await count('agent_run', `SELECT count(*)::int AS "n" FROM "agent_run" WHERE "node_run_id" = ANY($1::uuid[])`, [nodeRunIds.length ? nodeRunIds : [null]]);
  await count('agent_checkpoint', `SELECT count(*)::int AS "n" FROM "agent_checkpoint" WHERE "node_run_id" = ANY($1::uuid[])`, [nodeRunIds.length ? nodeRunIds : [null]]);
  await count('employee_decision', `SELECT count(*)::int AS "n" FROM "employee_decision" WHERE "id" = ANY($1::uuid[])`, [ticketIds.length ? ticketIds : [null]]);
  await count('resource_lease', `SELECT count(*)::int AS "n" FROM "resource_lease" WHERE "resource_key" = ANY($1::text[])`, [nodeRunIds.map((id) => 'node:' + id)]);
  await count('orchestration_trace_span', `SELECT count(*)::int AS "n" FROM "orchestration_trace_span" WHERE "trace_id" = ANY($1::text[])`, [traceIds.length ? traceIds : [null]]);
  await count('budget_allocation', `SELECT count(*)::int AS "n" FROM "budget_allocation" WHERE "id" = ANY($1::uuid[])`, [seed.allocChain.length ? seed.allocChain : [null]]);
  await count('employee', `SELECT count(*)::int AS "n" FROM "employee" WHERE "id" = $1::uuid`, [seed.employeeId || null]);
  await count('users', `SELECT count(*)::int AS "n" FROM "users" WHERE "id" = $1`, [seed.userAccount.id || 0]);
  const allZero = Object.values(residue).every((value) => Number(value) === 0);
  return { steps, residue, allZero };
}
