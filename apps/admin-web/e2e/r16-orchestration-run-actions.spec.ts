/**
 * 真栈浏览器 L4 验收（真 Chromium + 真 admin-api dist + 真 PG/Redis）。
 * CI：admin-web-e2e-authoritative job，`npx playwright test --config=playwright.r16-real-actions.config.ts`；本机手工执行同命令。
 *
 * R16 · run 级动作条（pause / resume / cancel）真浏览器验收（L4）。
 *
 * 这一批交付把 run 级动作挂在 RunTracePanel 上，同时出现在两个入口：
 *  · run 深链页 /orchestration-runs/:id；
 *  · 图详情页 /orchestration-graphs/:id?runId=<id>（选中 run 时）。
 * 本切片在真栈（独立真 PG 库 + docker Redis + 真 admin-api dist + 当前 src 的 vite
 * 生产构建 + vite preview + Playwright Chromium）里把三条路径跑通，并**只断言
 * 服务端事实**（node_run / run / intervention / resource_lease / budget_allocation）。
 *
 * 真栈与真浏览器，无 page.route、无 mock。造数全走真 API（登录取 ADMIN、建员工 /
 * 图 / 节点 / 边、startRun、预算分配、claim/start）；非根 node_run 没有建行 API，
 * 所以 B/C 两个在途 node_run 行直连真 PG 插入（与 r15 同款做法，证据里注明）。
 *
 * 反假绿：ACF_R16_FALSE_GREEN=tautology 把「pause 后全在途节点 blocked 且 run=paused」
 * 改成恒真，随后由 fail-closed 守卫强制转红（退出码必须非零），证据写
 * anti-false-green.json。
 */
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  apiCall,
  browserLoginAs,
  createEvidence,
  dbCount,
  dbQuery,
  FALSE_GREEN_MODE,
  falseGreenGuard,
  freePort,
  mark,
  startR16Stack,
  TAUTOLOGY_PROBE,
  waitPost,
  writeCleanup,
  type R16Stack,
} from './r16-stack.helper';
import {
  fail,
  mkdir,
  noteApi,
  noteClick,
  push,
  record,
  shot,
  writeJson,
  type Evidence,
  type Json,
} from './r13-evidence.helper';

const RUN_DIR = process.env.ACF_R16_RUN_DIR ?? '/tmp/acf-browser-r16-actions';
const TAG = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);

let stack: R16Stack | undefined;
let ev: Evidence;
let token = '';
let bootError = '';

interface Fixtures {
  adminUserId: number;
  employeeId: string;
  graphId: string;
  runId: string;
  traceId: string;
  nodeIds: string[];
  nodeKeys: string[];
  /** 根节点实例：claim/start 到 running 并持有租约。 */
  aNodeRunId: string;
  /** 非根在途实例（直连 PG 造）：running、无租约。 */
  bNodeRunId: string;
  cNodeRunId: string;
  empAllocId: string;
  runAllocId: string;
  /** 预算四层链上创建过的全部分配 id（清理用）。 */
  chainAllocIds: string[];
  /** A2 的 409 靶子 run（并发取消竞态）与其 trace。 */
  run2Id: string;
  trace2Id: string;
}

const fx = {
  adminUserId: 0,
  employeeId: '',
  graphId: '',
  runId: '',
  traceId: '',
  nodeIds: [] as string[],
  nodeKeys: [] as string[],
  aNodeRunId: '',
  bNodeRunId: '',
  cNodeRunId: '',
  empAllocId: '',
  runAllocId: '',
  chainAllocIds: [] as string[],
  run2Id: '',
  trace2Id: '',
} as Fixtures;

const allNodeRunIds = (): string[] => [fx.aNodeRunId, fx.bNodeRunId, fx.cNodeRunId].filter(Boolean);
const leaseKeys = (): string[] => allNodeRunIds().map((id) => 'node:' + id);
const runUrl = (): string => stack!.webUrl + '/orchestration-runs/' + fx.runId;
const graphUrl = (): string => stack!.webUrl + '/orchestration-graphs/' + fx.graphId + '?runId=' + fx.runId;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  mkdir(RUN_DIR);
  try {
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const apiPort = process.env.ACF_R16_API_PORT ?? String(await freePort());
      const webPort = process.env.ACF_R16_WEB_PORT ?? String(await freePort());
      try {
        stack = await startR16Stack({ apiPort, webPort, runDir: RUN_DIR, stackJsonName: 'stack-run-actions.json' });
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        if (!String((error as Error)?.message ?? '').includes('已占用')) break;
      }
    }
    if (!stack) throw lastError ?? new Error('stack undefined');
  } catch (error) {
    bootError = error instanceof Error ? error.message : String(error);
    writeJson(RUN_DIR, 'stack-error.json', { at: new Date().toISOString(), error: bootError });
    throw error;
  }
  ev = createEvidence(stack, 'evidence-run-actions.json', 'R16 run 级动作条 pause/resume/cancel 真浏览器验收');
  ev.url = stack.webUrl;
  ev.gaps.push(
    '真栈 = 独立随机库(真 PostgreSQL) + docker Redis + 真 admin-api dist + 当前 src 的 vite 生产构建 + vite preview + Playwright 自带 Chromium；无 page.route / 无 mock；端口为 OS 临时端口。',
  );
  ev.gaps.push(
    '非根 node_run 无创建 API：B/C 两个在途实例行直连真 PG 插入（state=running、input_snapshot={}、无租约）；其后的 pause/resume/cancel 状态转换与租约/预算副作用全部走真 API + 真浏览器点击。',
  );
  ev.gaps.push(
    'admin-api dist 用 "git archive HEAD apps/admin-api" 快照构建（工作树里并行 agent 的在途编辑会让 nest build 失败）；dist 源码版本见 stack.json 的 git.head。',
  );
  ev.gaps.push('仅 Chromium（Desktop Chrome 1440x900）；无 Firefox/WebKit。');
  ev.gaps.push(
    '真栈里没有 dispatch worker 消费队列：resume 之后的 queued 是真实 DB 事实，但未验证后续真的被 worker 取回执行。',
  );
});

test.afterAll(async () => {
  const steps: Json[] = [];
  let allZero = false;
  const residue: Json = {};
  try {
    if (stack) {
      const exec = async (label: string, sql: string, params: unknown[]) => {
        try {
          await dbQuery(stack!, sql, params);
          steps.push({ label, ok: true });
        } catch (error) {
          steps.push({ label, ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      };
      const ids = allNodeRunIds();
      const keys = leaseKeys();
      for (const [rid, trace] of [
        [fx.runId, fx.traceId],
        [fx.run2Id, fx.trace2Id],
      ] as const) {
        if (!rid) continue;
        await exec('merge_decision', 'DELETE FROM "merge_decision" WHERE "run_id" = $1::uuid', [rid]);
        await exec('orchestration_intervention', 'DELETE FROM "orchestration_intervention" WHERE "run_id" = $1::uuid', [rid]);
        await exec('orchestration_trace_span', 'DELETE FROM "orchestration_trace_span" WHERE "trace_id" = $1', [trace]);
        await exec(
          'agent_checkpoint',
          'DELETE FROM "agent_checkpoint" WHERE "node_run_id" IN (SELECT "id" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid)',
          [rid],
        );
        await exec('agent_run', 'DELETE FROM "agent_run" WHERE "node_run_id" IN (SELECT "id" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid)', [rid]);
        await exec('orchestration_node_run', 'DELETE FROM "orchestration_node_run" WHERE "run_id" = $1::uuid', [rid]);
        await exec('orchestration_run', 'DELETE FROM "orchestration_run" WHERE "id" = $1::uuid', [rid]);
      }
      void ids;
      if (fx.graphId) {
        await exec('orchestration_edge', 'DELETE FROM "orchestration_edge" WHERE "graph_id" = $1::uuid', [fx.graphId]);
        await exec('orchestration_node', 'DELETE FROM "orchestration_node" WHERE "graph_id" = $1::uuid', [fx.graphId]);
        await exec('orchestration_graph', 'DELETE FROM "orchestration_graph" WHERE "id" = $1::uuid', [fx.graphId]);
      }
      if (keys.length) {
        await exec('resource_lease', 'DELETE FROM "resource_lease" WHERE "resource_key" = ANY($1::text[])', [keys]);
        await exec('resource_lease_counter', 'DELETE FROM "resource_lease_counter" WHERE "resource_key" = ANY($1::text[])', [keys]);
      }
      if (fx.chainAllocIds.length) {
        // parent_id 是 ON DELETE SET NULL，一条 DELETE 删整条链即可。
        await exec('budget_allocation(chain)', 'DELETE FROM "budget_allocation" WHERE "id" = ANY($1::uuid[])', [fx.chainAllocIds]);
      }
      if (fx.employeeId) await exec('employee', 'DELETE FROM "employee" WHERE "id" = $1::uuid', [fx.employeeId]);

      const count = async (label: string, sql: string, params: unknown[]) => {
        try {
          residue[label] = await dbCount(stack!, sql, params);
        } catch (error) {
          residue[label] = 'error: ' + (error instanceof Error ? error.message : String(error));
        }
      };
      await count('orchestration_graph', 'SELECT COUNT(*)::int AS "n" FROM "orchestration_graph" WHERE "id" = $1::uuid', [fx.graphId || null]);
      await count('orchestration_node', 'SELECT COUNT(*)::int AS "n" FROM "orchestration_node" WHERE "graph_id" = $1::uuid', [fx.graphId || null]);
      await count('orchestration_edge', 'SELECT COUNT(*)::int AS "n" FROM "orchestration_edge" WHERE "graph_id" = $1::uuid', [fx.graphId || null]);
      await count('orchestration_run', 'SELECT COUNT(*)::int AS "n" FROM "orchestration_run" WHERE "id" = $1::uuid', [fx.runId || null]);
      await count('orchestration_node_run', 'SELECT COUNT(*)::int AS "n" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid', [fx.runId || null]);
      await count(
        'orchestration_intervention',
        'SELECT COUNT(*)::int AS "n" FROM "orchestration_intervention" WHERE "run_id" = ANY($1::uuid[])',
        [[fx.runId, fx.run2Id].filter(Boolean)],
      );
      await count('orchestration_trace_span', 'SELECT COUNT(*)::int AS "n" FROM "orchestration_trace_span" WHERE "trace_id" = ANY($1::text[])', [
        [fx.traceId, fx.trace2Id].filter(Boolean),
      ]);
      await count('resource_lease', 'SELECT COUNT(*)::int AS "n" FROM "resource_lease" WHERE "resource_key" = ANY($1::text[])', [keys]);
      await count('budget_allocation', 'SELECT COUNT(*)::int AS "n" FROM "budget_allocation" WHERE "id" = ANY($1::uuid[])', [fx.chainAllocIds]);
      await count('employee', 'SELECT COUNT(*)::int AS "n" FROM "employee" WHERE "id" = $1::uuid', [fx.employeeId || null]);
      allZero = Object.values(residue).every((value) => Number(value) === 0);
      push(ev, '清理复查：零残留', allZero ? 'PASS' : 'FAIL', residue);
    }
  } finally {
    writeCleanup(RUN_DIR, 'r16-orchestration-run-actions', {
      at: new Date().toISOString(),
      ids: {
        graphId: fx.graphId,
        runId: fx.runId,
        traceId: fx.traceId,
        run2Id: fx.run2Id,
        trace2Id: fx.trace2Id,
        chainAllocIds: fx.chainAllocIds,
        nodeRunIds: { a: fx.aNodeRunId, b: fx.bNodeRunId, c: fx.cNodeRunId },
        employeeId: fx.employeeId,
        runAllocId: fx.runAllocId,
        empAllocId: fx.empAllocId,
      },
      steps,
      residue,
      allZero,
    });
    try {
      await stack?.cleanup();
    } catch (error) {
      writeJson(RUN_DIR, 'stack-cleanup-error.json', {
        at: new Date().toISOString(),
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (ev) {
      ev.finishedAt = new Date().toISOString();
      writeJson(RUN_DIR, ev.file, ev);
    }
  }
});

/** 直连 PG 断言原文 + 回读行（证据里保留 SQL 与行，便于复核）。 */
function noteDb(name: string, rows: unknown, extra: Json = {}): void {
  ev.dbAssertions.push({ at: new Date().toISOString(), name, rows, ...extra });
}

async function openZh(page: Page): Promise<void> {
  page.setDefaultTimeout(25_000);
  await browserLoginAs(page, stack!, ev, 'admin', stack!.adminPassword, /^(admin|ADMIN)$/, 'zh');
}

async function actionButtons(page: Page) {
  const one = async (action: 'pause' | 'resume' | 'cancel') => {
    const btn = page.getByTestId('orch-run-act-' + action);
    return {
      visible: await btn.isVisible(),
      disabled: await btn.isDisabled(),
      title: await btn.getAttribute('title'),
      ariaLabel: await btn.getAttribute('aria-label'),
    };
  };
  return { pause: await one('pause'), resume: await one('resume'), cancel: await one('cancel') };
}

async function nodeRunTexts(page: Page): Promise<string[]> {
  return await page.locator('[data-testid="orch-run-node"]').evaluateAll((els) =>
    els.map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()),
  );
}

test('R16-A1 真 API 造 run 夹具 + run 深链门控（created：pause/cancel 可用、resume 置灰）', async ({ page, request }) => {
  const login = await apiCall<{ accessToken?: string }>(stack!, request, 'POST', '/auth/login', undefined, {
    username: 'admin',
    password: stack!.adminPassword,
  });
  token = login.body?.accessToken ?? '';
  record(ev, 'API：ADMIN 真登录', (login.status === 200 || login.status === 201) && !!token, {
    status: login.status,
    url: login.url,
  });
  const profile = await apiCall<Json>(stack!, request, 'GET', '/auth/profile', token);
  fx.adminUserId = Number(profile.body?.id ?? 0);
  record(ev, 'API：GET /auth/profile 取 admin userId', profile.status === 200 && fx.adminUserId > 0, {
    status: profile.status,
    adminUserId: fx.adminUserId,
    role: profile.body?.role,
  });

  mark('phase 1: graph fixtures');
  const employee = await apiCall<{ id?: string }>(stack!, request, 'POST', '/employees', token, {
    name: 'R16-actions-owner-' + TAG,
    title: 'R16 run 级动作验收工位',
  });
  fx.employeeId = String(employee.body?.id ?? '');
  record(ev, 'API：POST /employees 造图归属员工', employee.status === 201 && !!fx.employeeId, {
    status: employee.status,
    employeeId: fx.employeeId,
  });

  const graph = await apiCall<{ id?: string }>(stack!, request, 'POST', '/orchestration-graphs', token, {
    name: 'R16-actions-' + TAG,
    version: 1,
    ownerEmployeeId: fx.employeeId,
    dedupeKey: 'r16actions-graph-' + TAG,
    spec: { source: 'r16-run-actions-e2e' },
  });
  fx.graphId = String(graph.body?.id ?? '');
  record(ev, 'API：POST /orchestration-graphs 造真图', graph.status === 201 && !!fx.graphId, {
    status: graph.status,
    graphId: fx.graphId,
  });

  for (const suffix of ['a', 'b', 'c']) {
    const nodeKey = 'r16-' + suffix + '-' + TAG;
    fx.nodeKeys.push(nodeKey);
    const node = await apiCall<{ id?: string }>(
      stack!,
      request,
      'POST',
      '/orchestration-graphs/' + fx.graphId + '/nodes',
      token,
      { nodeKey, nodeType: 'script', config: { marker: nodeKey }, maxAttempts: 3 },
    );
    fx.nodeIds.push(String(node.body?.id ?? ''));
    record(ev, 'API：POST 节点 ' + nodeKey, node.status === 201 && !!node.body?.id, {
      status: node.status,
      nodeId: node.body?.id,
      nodeKey,
    });
  }
  for (const [i, pair] of [[0, 1] as const, [1, 2] as const].entries()) {
    const edge = await apiCall<{ id?: string }>(
      stack!,
      request,
      'POST',
      '/orchestration-graphs/' + fx.graphId + '/edges',
      token,
      {
        fromNodeId: fx.nodeIds[pair[0]],
        toNodeId: fx.nodeIds[pair[1]],
        branchKey: 'r16-e' + (i + 1) + '-' + TAG,
        condition: { stage: 'r16' },
      },
    );
    record(ev, 'API：POST 边 ' + pair[0] + '→' + pair[1], edge.status === 201 && !!edge.body?.id, {
      status: edge.status,
      edgeId: edge.body?.id,
    });
  }

  mark('phase 2: startRun + 非根 node_run');
  fx.traceId = 'r16actions-trace-' + TAG;
  const run = await apiCall<{ id?: string; state?: string; traceId?: string; nodeRuns?: Json[] }>(
    stack!,
    request,
    'POST',
    '/orchestration-graphs/' + fx.graphId + '/runs',
    token,
    {
      graphVersion: 1,
      rootWorkItemId: randomUUID(),
      idempotencyKey: 'r16actions-run-' + TAG,
      traceId: fx.traceId,
      contextSnapshot: { source: 'r16-run-actions-e2e' },
    },
  );
  fx.runId = String(run.body?.id ?? '');
  const rootRow = (run.body?.nodeRuns ?? []).find((nr) => nr?.nodeId === fx.nodeIds[0]);
  fx.aNodeRunId = String(rootRow?.id ?? '');
  record(
    ev,
    'API：startRun（run=created —— 真栈没有 dispatch worker，run 停在 created；根 node_run=created/attempt1）',
    run.status === 201 && !!fx.runId && !!fx.aNodeRunId && run.body?.state === 'created' && rootRow?.state === 'created',
    {
      status: run.status,
      runId: fx.runId,
      runState: run.body?.state,
      nodeRuns: (run.body?.nodeRuns ?? []).map((n) => ({ id: n.id, nodeId: n.nodeId, state: n.state })),
    },
  );

  fx.bNodeRunId = randomUUID();
  fx.cNodeRunId = randomUUID();
  for (const [id, nodeId] of [
    [fx.bNodeRunId, fx.nodeIds[1]],
    [fx.cNodeRunId, fx.nodeIds[2]],
  ] as const) {
    await dbQuery(
      stack!,
      'INSERT INTO "orchestration_node_run" ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq","dedupe_key") VALUES ($1::uuid,$2::uuid,$3::uuid,\'running\',1,\'{}\'::jsonb,0,$4)',
      [id, fx.runId, nodeId, fx.runId + ':' + nodeId],
    );
  }
  record(ev, '直连真 PG：补 B/C 两个 running 在途实例（无租约，非根 node_run 无建行 API）', true, {
    bNodeRunId: fx.bNodeRunId,
    cNodeRunId: fx.cNodeRunId,
  });

  mark('phase 3: budget + claim/start 根节点');
  // 预算四层链 employee → clone → work_item → run：服务端要求父层级恰好高一级
  // （把 run 直接挂在 employee 下会被 400 EMPLOYEE_BUDGET_INVALID 拒掉）。
  const periodStart = new Date(Date.now() - 3_600_000).toISOString();
  const periodEnd = new Date(Date.now() + 86_400_000).toISOString();
  const chain = [
    { scope: 'employee', scopeId: fx.employeeId, amountRu: 1000 },
    { scope: 'clone', scopeId: randomUUID(), amountRu: 900 },
    { scope: 'work_item', scopeId: randomUUID(), amountRu: 800 },
    { scope: 'run', scopeId: fx.runId, amountRu: 700 },
  ];
  let parentId = '';
  for (const layer of chain) {
    const alloc = await apiCall<{ id?: string }>(stack!, request, 'POST', '/employee-budget-allocations', token, {
      scope: layer.scope,
      scopeId: layer.scopeId,
      ...(parentId ? { parentId } : {}),
      amountRu: layer.amountRu,
      periodStart,
      periodEnd,
    });
    const allocId = String(alloc.body?.id ?? '');
    if (allocId) fx.chainAllocIds.push(allocId);
    if (layer.scope === 'employee') fx.empAllocId = allocId;
    if (layer.scope === 'run') fx.runAllocId = allocId;
    record(ev, 'API：POST /employee-budget-allocations（' + layer.scope + ' 层 ' + layer.amountRu + ' RU）', alloc.status === 201 && !!allocId, {
      status: alloc.status,
      scope: layer.scope,
      scopeId: layer.scopeId,
      parentId: parentId || null,
      allocId,
    });
    if (alloc.status !== 201) break;
    parentId = allocId;
  }
  const reserve = await apiCall<Json>(
    stack!,
    request,
    'POST',
    '/employee-budget-allocations/' + fx.runAllocId + '/reserve',
    token,
    { amountRu: 100 },
  );
  record(ev, 'API：POST budget reserve（run 层 reserved=100，取消后应归零）', reserve.status === 200 && Number(reserve.body?.reserved) === 100, {
    status: reserve.status,
    reserved: reserve.body?.reserved,
  });
  await dbQuery(
    stack!,
    'UPDATE "orchestration_node_run" SET "budget_allocation_id" = $1::uuid WHERE "run_id" = $2::uuid',
    [fx.runAllocId, fx.runId],
  );

  const claimA = await apiCall<Json>(stack!, request, 'POST', '/orchestration-node-runs/' + fx.aNodeRunId + '/claim', token);
  const aToken = Number(claimA.body?.fencingToken ?? 0);
  record(ev, 'API：claim 根节点（created→queued + 租约）', claimA.status === 200 && aToken > 0, {
    status: claimA.status,
    fencingToken: aToken,
  });
  const startA = await apiCall<Json>(
    stack!,
    request,
    'POST',
    '/orchestration-node-runs/' + fx.aNodeRunId + '/start',
    token,
    { workItemId: randomUUID(), employeeId: fx.employeeId, fencingToken: aToken },
  );
  record(ev, 'API：start 根节点（queued→running，持租约）', startA.status === 200 && startA.body?.state === 'running', {
    status: startA.status,
    state: startA.body?.state,
  });

  const setupRows = await dbQuery<Json>(
    stack!,
    'SELECT "id","state","attempt" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid ORDER BY "id"',
    [fx.runId],
  );
  const setupLeases = await dbQuery<Json>(
    stack!,
    'SELECT "id","resource_key" FROM "resource_lease" WHERE "resource_key" = ANY($1::text[])',
    [leaseKeys()],
  );
  noteDb('setup: node_run 三行 + 租约', setupRows, { leases: setupLeases });
  record(
    ev,
    'PG：三个在途实例（A=running 持租约；B/C=running 无租约），run=created',
    setupRows.length === 3 &&
      setupRows.every((row) => row.state === 'running') &&
      setupLeases.filter((lease) => lease.resource_key === 'node:' + fx.aNodeRunId).length === 1,
    { rows: setupRows, leases: setupLeases },
  );

  mark('phase 4: run 深链页门控');
  await openZh(page);
  noteClick(ev, 'goto run 深链页', { url: runUrl() });
  await page.goto(runUrl());
  const actions = page.getByTestId('orch-run-actions');
  await expect(actions).toBeVisible({ timeout: 25_000 });
  await expect(actions).toHaveAttribute('data-run-state', 'created', { timeout: 25_000 });
  const runningButtons = await actionButtons(page);
  record(
    ev,
    'UI 门控（run=created）：pause/cancel 可用、resume 置灰且 title 说明原因；三键始终渲染',
    runningButtons.pause.visible &&
      runningButtons.pause.disabled === false &&
      runningButtons.cancel.visible &&
      runningButtons.cancel.disabled === false &&
      runningButtons.resume.visible &&
      runningButtons.resume.disabled === true &&
      (runningButtons.resume.title ?? '').length > 0,
    runningButtons,
  );
  await shot(RUN_DIR, page, ev, 'r16-01-run-actions-running');
});

test('R16-A2 失败路径（真实 409 竞态）：本地化错误条 + 不乐观更新 + 不重拉', async ({ page, request }) => {
  // 用第二个 run 做失败靶子：另一个操作者（真 API）先把这个 run 取消，页面读模型仍是
  // created（pause 可用），于是点 pause 会拿到真实的 409 —— 没有 mock、没有改 PG 造假。
  mark('phase 1: 造 run2 作为 409 靶子');
  const trace2 = 'r16actions-trace2-' + TAG;
  const run2 = await apiCall<{ id?: string; state?: string; nodeRuns?: Json[] }>(
    stack!,
    request,
    'POST',
    '/orchestration-graphs/' + fx.graphId + '/runs',
    token,
    {
      graphVersion: 1,
      rootWorkItemId: randomUUID(),
      idempotencyKey: 'r16actions-run2-' + TAG,
      traceId: trace2,
      contextSnapshot: { source: 'r16-run-actions-e2e-409' },
    },
  );
  fx.run2Id = String(run2.body?.id ?? '');
  fx.trace2Id = trace2;
  record(ev, 'API：startRun 造第二个 run（409 靶子，state=created）', run2.status === 201 && !!fx.run2Id && run2.body?.state === 'created', {
    status: run2.status,
    run2Id: fx.run2Id,
    state: run2.body?.state,
  });
  const run2Url = stack!.webUrl + '/orchestration-runs/' + fx.run2Id;

  await openZh(page);
  await page.goto(run2Url);
  const actions = page.getByTestId('orch-run-actions');
  await expect(actions).toHaveAttribute('data-run-state', 'created', { timeout: 25_000 });
  await expect(page.getByTestId('orch-run-act-pause')).toBeEnabled({ timeout: 15_000 });

  let detailGets = 0;
  page.on('request', (req) => {
    try {
      if (req.method() === 'GET' && new URL(req.url()).pathname === '/api/orchestration-runs/' + fx.run2Id) detailGets += 1;
    } catch {
      /* ignore */
    }
  });
  let pausePosts = 0;
  page.on('request', (req) => {
    try {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/orchestration/runs/' + fx.run2Id + '/pause') pausePosts += 1;
    } catch {
      /* ignore */
    }
  });

  // 并发操作者：真 API 取消 run2（run=cancelled 后 pause 必然 409）。
  const cancel2 = await apiCall<Json>(stack!, request, 'POST', '/orchestration/runs/' + fx.run2Id + '/cancel', token, {
    reason: 'R16 验收：并发操作者取消 run2，制造真实 409',
    idempotencyKey: 'r16actions-run2-cancel-' + TAG,
  });
  record(ev, 'API（另一个操作者）：POST /orchestration/runs/:run2Id/cancel → 200（run2=cancelled）', cancel2.status === 200, {
    status: cancel2.status,
    afterState: cancel2.body?.afterState,
  });
  const getsBefore = detailGets;
  const postsBefore = pausePosts;

  noteClick(ev, 'click orch-run-act-pause（服务端 run2 已被取消，期望 409）');
  await page.getByTestId('orch-run-act-pause').click();
  const dialog = page.getByTestId('orch-run-action-dialog');
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  const effect = await page.getByTestId('orch-run-action-effect').textContent();
  record(ev, 'pause 二次确认：副作用文案写明「暂停该 run 全部在途节点并释放租约」', (effect ?? '').includes('暂停该 run 全部在途节点') && (effect ?? '').includes('释放租约'), {
    effect,
  });
  record(ev, '二次确认之前未发任何 pause 请求（先确认后提交）', pausePosts === postsBefore, { pausePosts, postsBefore });
  await page.getByTestId('orch-run-action-reason').fill('R16 验收：在被取消的 run 上点暂停，制造真实 409');
  const respPromise = waitPost(page, '/api/orchestration/runs/' + fx.run2Id + '/pause');
  await dialog.getByRole('button', { name: '确认执行' }).click();
  const resp = await respPromise;
  noteApi(ev, 'POST /api/orchestration/runs/:runId/pause（服务端 run=cancelled → 409）', resp);
  record(ev, '真 POST 返回 409（服务端状态冲突，不是前端拦下）', resp.status() === 409, { status: resp.status() });

  const banner = page.getByTestId('orch-action-error');
  await expect(banner).toBeVisible({ timeout: 15_000 });
  const bannerText = (await banner.textContent()) ?? '';
  const bannerRole = await banner.getAttribute('role');
  record(
    ev,
    'UI 失败态：role=alert 错误条出现，文案为前端本地化词条且不含服务端内部 reason 码（run_not_pausable / ORCH_NODE_NOT_RUNNABLE）',
    bannerRole === 'alert' &&
      bannerText.trim().length > 0 &&
      !bannerText.includes('run_not_pausable') &&
      !bannerText.includes('ORCH_NODE_NOT_RUNNABLE'),
    { bannerRole, bannerText },
  );

  await expect(actions).toHaveAttribute('data-run-state', 'created', { timeout: 5_000 });
  record(
    ev,
    '无乐观更新：409 后 data-run-state 仍是 created（服务端其实是 cancelled），且未触发重拉',
    detailGets === getsBefore && pausePosts === postsBefore + 1,
    { dataRunState: await actions.getAttribute('data-run-state'), detailGets, getsBefore, pausePosts, postsBefore },
  );
  const run2Rows = await dbQuery<Json>(stack!, 'SELECT "state" FROM "orchestration_run" WHERE "id" = $1::uuid', [fx.run2Id]);
  const pauseInt2 = await dbCount(
    stack!,
    'SELECT COUNT(*)::int AS "n" FROM "orchestration_intervention" WHERE "run_id" = $1::uuid AND "action" = \'pause\'',
    [fx.run2Id],
  );
  const nodeRuns2 = await dbQuery<Json>(stack!, 'SELECT "id","state" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid', [fx.run2Id]);
  noteDb('409 后 run2 / node_run / pause 干预行', { run2: run2Rows[0], nodeRuns2 }, { pauseInt2 });
  record(
    ev,
    'PG：失败的 pause 零副作用（run2 仍 cancelled、节点仍 cancelled、0 条 pause 干预行）',
    run2Rows[0]?.state === 'cancelled' &&
      nodeRuns2.every((row) => row.state === 'cancelled') &&
      pauseInt2 === 0,
    { run2: run2Rows[0], nodeRuns2, pauseInt2 },
  );
  await shot(RUN_DIR, page, ev, 'r16-02-error-banner-409-zh');

  // 语言热切换（真点击 header 的 lang-toggle，i18n 重渲染同一棵组件树）。
  noteClick(ev, 'click lang-toggle（zh → en，热切换不刷新页面）');
  await page.getByTestId('lang-toggle').click();
  await expect(actions).toHaveAttribute('aria-label', 'Run-level actions', { timeout: 15_000 });
  const enPauseLabel = await page.getByTestId('orch-run-act-pause').getAttribute('aria-label');
  record(ev, '语言热切换生效：动作条 aria 切到 en（Pause run: …）', (enPauseLabel ?? '').includes('Pause run'), {
    enPauseLabel,
  });
  const staleBannerText = ((await banner.textContent()) ?? '').trim();
  const staleCjk = /[\u4e00-\u9fff]/.test(staleBannerText);
  // R16 修复点（D2）回归：页面存的是原始 error 对象（useState<unknown>），
  // 渲染期由 bannerText(error, labels) 按当前语言重译，所以热切换后这条**既有的**
  // 错误条必须跟着变成 en —— 它不再是「已翻译字符串」的一次性快照。
  record(
    ev,
    '回归（D2）：既有错误条随语言热切换重译——zh→en 后同一条 409 错误条无 CJK（不再是切换前的中文快照）',
    !staleCjk && staleBannerText.length > 0,
    { staleBannerText, staleCjk, enPauseLabel },
  );

  // 真正的 en 断言：在 en 界面里**新发生一次**失败，错误条必须是 en（不直出服务端中文）。
  await page.getByTestId('orch-run-act-pause').click();
  const dialogEn = page.getByTestId('orch-run-action-dialog');
  await expect(dialogEn).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('orch-run-action-reason').fill('R16 acceptance: real 409 in en locale');
  const respPromiseEn = waitPost(page, '/api/orchestration/runs/' + fx.run2Id + '/pause');
  await dialogEn.getByRole('button', { name: 'Confirm' }).click();
  const respEn = await respPromiseEn;
  noteApi(ev, 'POST /api/orchestration/runs/:runId/pause（en 界面，409）', respEn);
  await expect(banner).toBeVisible({ timeout: 15_000 });
  const enBannerText = ((await banner.textContent()) ?? '').trim();
  record(
    ev,
    'en 界面：新发生的 409 错误条无 CJK 泄漏（不直出服务端中文 message）',
    respEn.status() === 409 && !/[\u4e00-\u9fff]/.test(enBannerText) && enBannerText.length > 0,
    { status: respEn.status(), enBannerText },
  );
  await shot(RUN_DIR, page, ev, 'r16-03-error-banner-409-en');
});

test('R16-A3 pause 成功：二次确认 → 200 → 重拉（paused）+ PG 全在途节点 blocked/租约消失', async ({ page }) => {
  await openZh(page);
  await page.goto(runUrl());
  const actions = page.getByTestId('orch-run-actions');
  await expect(actions).toHaveAttribute('data-run-state', 'created', { timeout: 25_000 });

  noteClick(ev, 'click orch-run-act-pause');
  await page.getByTestId('orch-run-act-pause').click();
  const dialog = page.getByTestId('orch-run-action-dialog');
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  const effect = (await page.getByTestId('orch-run-action-effect').textContent()) ?? '';
  record(ev, 'pause 确认框副作用文案 = 暂停该 run 全部在途节点 + 释放租约 + 旧执行者被 fencing', effect.includes('暂停该 run 全部在途节点') && effect.includes('fencing'), {
    effect,
  });
  await page.getByTestId('orch-run-action-reason').fill('R16 验收：暂停整个 run 的全部在途节点');
  await shot(RUN_DIR, page, ev, 'r16-04-pause-confirm-dialog');

  const respPromise = waitPost(page, '/api/orchestration/runs/' + fx.runId + '/pause');
  await dialog.getByRole('button', { name: '确认执行' }).click();
  const resp = await respPromise;
  const body = (await resp.json().catch(() => ({}))) as Json;
  const data: Json = body?.data ?? body;
  noteApi(ev, 'POST /api/orchestration/runs/:runId/pause', resp);
  const pausedIds: string[] = Array.isArray(data?.pausedNodeRunIds) ? data.pausedNodeRunIds.map(String).sort() : [];
  record(
    ev,
    '真 POST /api/orchestration/runs/:runId/pause → 200（action=pause, created→paused, pausedNodeRunIds=三个在途实例）',
    resp.status() === 200 &&
      data?.action === 'pause' &&
      data?.beforeState === 'created' &&
      data?.afterState === 'paused' &&
      JSON.stringify(pausedIds) === JSON.stringify(allNodeRunIds().sort()),
    { status: resp.status(), data, pausedIds },
  );

  await expect(actions).toHaveAttribute('data-run-state', 'paused', { timeout: 25_000 });
  const nodeTextsPaused = await nodeRunTexts(page);
  record(ev, 'UI 重拉：data-run-state=created→paused，节点实例一律显示「已阻塞」', nodeTextsPaused.length === 3 && nodeTextsPaused.every((text) => text.includes('已阻塞')), {
    nodeTextsPaused,
    dataRunState: await actions.getAttribute('data-run-state'),
  });
  const pausedButtons = await actionButtons(page);
  record(
    ev,
    'UI 门控（run=paused）：resume/cancel 可用、pause 置灰（不能对已暂停的 run 再暂停）',
    pausedButtons.resume.disabled === false && pausedButtons.cancel.disabled === false && pausedButtons.pause.disabled === true,
    pausedButtons,
  );

  const nodeRows = await dbQuery<Json>(
    stack!,
    'SELECT "id","state","attempt" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid ORDER BY "id"',
    [fx.runId],
  );
  const runRows = await dbQuery<Json>(stack!, 'SELECT "id","state" FROM "orchestration_run" WHERE "id" = $1::uuid', [fx.runId]);
  const leases = await dbQuery<Json>(stack!, 'SELECT "id","resource_key" FROM "resource_lease" WHERE "resource_key" = ANY($1::text[])', [leaseKeys()]);
  const intRows = await dbQuery<Json>(
    stack!,
    'SELECT "id","run_id","node_run_id","action","actor_user_id","before_state","after_state","reason","idempotency_key" FROM "orchestration_intervention" WHERE "run_id" = $1::uuid ORDER BY "created_at"',
    [fx.runId],
  );
  noteDb('pause 后 node_run/run/lease/intervention', nodeRows, { run: runRows[0], leases, interventions: intRows });
  const pausedOk =
    TAUTOLOGY_PROBE ||
    (nodeRows.length === 3 &&
      nodeRows.every((row) => row.state === 'blocked' && Number(row.attempt) === 1) &&
      runRows[0]?.state === 'paused' &&
      leases.length === 0);
  record(ev, 'PG：pause 后三个在途实例全部 blocked（attempt 不变）、run=paused、三个租约全部消失', pausedOk, {
    nodeRows,
    run: runRows[0],
    leases,
    tautology: TAUTOLOGY_PROBE,
  });
  record(
    ev,
    'PG：pause 写 1 条 run 级干预行（node_run_id IS NULL，before=created after=paused，actor=ADMIN，reason 落库）',
    intRows.length === 1 &&
      intRows[0]?.node_run_id === null &&
      intRows[0]?.action === 'pause' &&
      intRows[0]?.before_state === 'created' &&
      intRows[0]?.after_state === 'paused' &&
      Number(intRows[0]?.actor_user_id) === fx.adminUserId &&
      String(intRows[0]?.reason ?? '').includes('R16 验收'),
    { intRows, adminUserId: fx.adminUserId },
  );
  await shot(RUN_DIR, page, ev, 'r16-05-after-pause-paused');
  falseGreenGuard(ev, RUN_DIR, 'PG：pause 后三个在途实例全部 blocked、run=paused、三个租约全部消失');
});

test('R16-A4 resume 成功：1 条 run 级 + 每节点 1 条干预行；全 blocked→queued、run=running', async ({ page }) => {
  await openZh(page);
  await page.goto(runUrl());
  const actions = page.getByTestId('orch-run-actions');
  await expect(actions).toHaveAttribute('data-run-state', 'paused', { timeout: 25_000 });

  noteClick(ev, 'click orch-run-act-resume');
  await page.getByTestId('orch-run-act-resume').click();
  const dialog = page.getByTestId('orch-run-action-dialog');
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  const effect = (await page.getByTestId('orch-run-action-effect').textContent()) ?? '';
  record(ev, 'resume 确认框副作用文案 = 批量恢复全部 blocked 节点 + 重新排队 + 非暂停态 409 且不改写', effect.includes('批量恢复') && effect.includes('409'), {
    effect,
  });
  await page.getByTestId('orch-run-action-reason').fill('R16 验收：恢复整个 run 的全部 blocked 节点');
  const respPromise = waitPost(page, '/api/orchestration/runs/' + fx.runId + '/resume');
  await dialog.getByRole('button', { name: '确认执行' }).click();
  const resp = await respPromise;
  const body = (await resp.json().catch(() => ({}))) as Json;
  const data: Json = body?.data ?? body;
  noteApi(ev, 'POST /api/orchestration/runs/:runId/resume', resp);
  const resumedIds: string[] = Array.isArray(data?.resumedNodeRunIds) ? data.resumedNodeRunIds.map(String).sort() : [];
  record(
    ev,
    '真 POST /api/orchestration/runs/:runId/resume → 200（action=resume, runBeforeState=paused → runAfterState=running, resumedNodeRunIds=三个实例）',
    resp.status() === 200 &&
      data?.action === 'resume' &&
      // run 级 handle 的 run 侧转换在 runBeforeState / runAfterState；顶层 beforeState/afterState
      // 是「第一个节点」的粒度（blocked→queued），两者都如实回读，见 evidence。
      data?.runBeforeState === 'paused' &&
      data?.runAfterState === 'running' &&
      JSON.stringify(resumedIds) === JSON.stringify(allNodeRunIds().sort()),
    { status: resp.status(), runBeforeState: data?.runBeforeState, runAfterState: data?.runAfterState, resumedIds, topLevelStates: { before: data?.beforeState, after: data?.afterState } },
  );

  await expect(actions).toHaveAttribute('data-run-state', 'running', { timeout: 25_000 });
  const nodeTextsResumed = await nodeRunTexts(page);
  record(ev, 'UI 重拉：data-run-state=paused→running，节点实例显示「已入队」（不再未知状态）', nodeTextsResumed.length === 3 && nodeTextsResumed.every((text) => text.includes('已入队')), {
    nodeTextsResumed,
  });

  const nodeRows = await dbQuery<Json>(
    stack!,
    'SELECT "id","state" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid ORDER BY "id"',
    [fx.runId],
  );
  const runRows = await dbQuery<Json>(stack!, 'SELECT "state" FROM "orchestration_run" WHERE "id" = $1::uuid', [fx.runId]);
  const leases = await dbQuery<Json>(stack!, 'SELECT "resource_key","fencing_token" FROM "resource_lease" WHERE "resource_key" = ANY($1::text[])', [leaseKeys()]);
  const runLevel = await dbQuery<Json>(
    stack!,
    'SELECT "action","before_state","after_state" FROM "orchestration_intervention" WHERE "run_id" = $1::uuid AND "node_run_id" IS NULL ORDER BY "created_at"',
    [fx.runId],
  );
  const nodeLevel = await dbQuery<Json>(
    stack!,
    'SELECT "action","node_run_id","before_state","after_state" FROM "orchestration_intervention" WHERE "run_id" = $1::uuid AND "node_run_id" IS NOT NULL ORDER BY "created_at"',
    [fx.runId],
  );
  noteDb('resume 后 node_run/run/lease/intervention', nodeRows, { run: runRows[0], leases, runLevel, nodeLevel });
  record(
    ev,
    'PG：resume 后三个实例全部 queued、run=running、每个实例重新持有一个租约',
    nodeRows.length === 3 && nodeRows.every((row) => row.state === 'queued') && runRows[0]?.state === 'running' && leases.length === 3,
    { nodeRows, run: runRows[0], leases },
  );
  // run 级行里还有上一轮 pause 那条：只看 resume 的那一条（run 级 + 每节点各 1 条）。
  const resumeRunLevel = runLevel.filter((row) => row.action === 'resume');
  record(
    ev,
    'PG：resume 干预行粒度 = run 级 1 条（before=paused after=running）+ 每节点 1 条（blocked→queued），共 3 条节点级',
    resumeRunLevel.length === 1 &&
      resumeRunLevel[0]?.before_state === 'paused' &&
      resumeRunLevel[0]?.after_state === 'running' &&
      nodeLevel.length === 3 &&
      nodeLevel.every((row) => row.action === 'resume' && row.before_state === 'blocked' && row.after_state === 'queued'),
    { runLevel, resumeRunLevel, nodeLevel },
  );
  // 夹具卫生：真栈里 admin-api 自带 dispatch worker（每整分钟扫 queued 节点）。
  // B/C/A 都没有真实执行器，被派发会立刻在传输层失败并落 failed，从而与下一轮
  // 「run 级 cancel」抢跑（实测 1/4 概率）。这里把 assigned_employee_id 清空，
  // 让派发按 employee_missing 跳过——被验收的 resume/cancel 语义不受影响（不看该列）。
  const cleared = await dbQuery<Json>(
    stack!,
    'UPDATE "orchestration_node_run" SET "assigned_employee_id" = NULL WHERE "run_id" = $1::uuid RETURNING "id"',
    [fx.runId],
  );
  record(ev, '夹具卫生：清空 assigned_employee_id，避免 dispatch worker 抢跑没有执行器的合成实例', cleared.length === 3, {
    cleared: cleared.length,
    note: '真栈自带 dispatch cron（0 * * * * *）；不这么做时 3 秒窗口内有 ~5% 概率把 queued 节点派发成 failed',
  });
  await shot(RUN_DIR, page, ev, 'r16-06-after-resume-running');
});

test('R16-A5 cancel 成功：全 cancelled + 租约释放 + 预算 reserved 归零 + 终态三键禁用（图详情页同一动作条）', async ({ page }) => {
  await openZh(page);
  noteClick(ev, 'goto 图详情页（带 runId 深链）', { url: graphUrl() });
  await page.goto(graphUrl());
  await expect(page.getByTestId('orch-detail-page')).toBeVisible({ timeout: 25_000 });
  const actions = page.getByTestId('orch-run-actions');
  await expect(actions).toBeVisible({ timeout: 25_000 });
  await expect(actions).toHaveAttribute('data-run-state', 'running', { timeout: 25_000 });
  record(ev, '图详情页选中 run 时同样挂 run 级动作条（data-run-state=running）', true, {
    dataRunState: await actions.getAttribute('data-run-state'),
    url: page.url(),
  });
  await shot(RUN_DIR, page, ev, 'r16-07-graph-detail-run-actions');

  const preCancel = await dbQuery<Json>(stack!, 'SELECT "id","state" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid', [fx.runId]);
  noteClick(ev, 'click orch-run-act-cancel');
  await page.getByTestId('orch-run-act-cancel').click();
  const dialog = page.getByTestId('orch-run-action-dialog');
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  const effect = (await page.getByTestId('orch-run-action-effect').textContent()) ?? '';
  record(ev, 'cancel 确认框副作用文案 = 取消整 run + 释放预算切片 + 全在途节点取消 + 幂等', effect.includes('取消整 run 并释放预算切片') && effect.includes('幂等'), {
    effect,
  });
  await page.getByTestId('orch-run-action-reason').fill('R16 验收：取消整个 run 并释放预算切片');
  const respPromise = waitPost(page, '/api/orchestration/runs/' + fx.runId + '/cancel');
  await dialog.getByRole('button', { name: '确认执行' }).click();
  const resp = await respPromise;
  const body = (await resp.json().catch(() => ({}))) as Json;
  const data: Json = body?.data ?? body;
  noteApi(ev, 'POST /api/orchestration/runs/:runId/cancel', resp);
  record(
    ev,
    '真 POST /api/orchestration/runs/:runId/cancel → 200（action=cancel, afterState=cancelled）',
    resp.status() === 200 && data?.action === 'cancel' && data?.afterState === 'cancelled',
    { status: resp.status(), data },
  );

  await expect(actions).toHaveAttribute('data-run-state', 'cancelled', { timeout: 25_000 });
  const terminalButtons = await actionButtons(page);
  record(
    ev,
    'UI 终态门控（run=cancelled）：三个按钮仍渲染但全部禁用（不是「凭空消失」）',
    terminalButtons.pause.visible &&
      terminalButtons.resume.visible &&
      terminalButtons.cancel.visible &&
      terminalButtons.pause.disabled &&
      terminalButtons.resume.disabled &&
      terminalButtons.cancel.disabled,
    terminalButtons,
  );
  const nodeTextsCancelled = await nodeRunTexts(page);
  record(ev, 'UI 重拉：节点实例一律显示「已取消」', nodeTextsCancelled.length === 3 && nodeTextsCancelled.every((text) => text.includes('已取消')), {
    nodeTextsCancelled,
  });

  const nodeRows = await dbQuery<Json>(stack!, 'SELECT "id","state" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid', [fx.runId]);
  const runRows = await dbQuery<Json>(stack!, 'SELECT "state" FROM "orchestration_run" WHERE "id" = $1::uuid', [fx.runId]);
  const leases = await dbQuery<Json>(stack!, 'SELECT "resource_key" FROM "resource_lease" WHERE "resource_key" = ANY($1::text[])', [leaseKeys()]);
  const alloc = await dbQuery<Json>(stack!, 'SELECT "scope","amount_ru","reserved","settled" FROM "budget_allocation" WHERE "id" = $1::uuid', [fx.runAllocId]);
  const cancelInt = await dbQuery<Json>(
    stack!,
    'SELECT "run_id","node_run_id","action","before_state","after_state" FROM "orchestration_intervention" WHERE "run_id" = $1::uuid AND "action" = \'cancel\'',
    [fx.runId],
  );
  noteDb('cancel 后 node_run/run/lease/budget/intervention', nodeRows, {
    run: runRows[0],
    leases,
    allocation: alloc[0],
    cancelInterventions: cancelInt,
  });
  record(
    ev,
    'PG：cancel 后三个实例全部 cancelled、run=cancelled、租约全部释放',
    nodeRows.length === 3 && nodeRows.every((row) => row.state === 'cancelled') && runRows[0]?.state === 'cancelled' && leases.length === 0,
    { preCancel, nodeRows, run: runRows[0], leases },
  );
  record(ev, 'PG：预算 reserved 归零（release 未用预留，reserved 0 / settled 0 / amount 700）', Number(alloc[0]?.reserved) === 0 && Number(alloc[0]?.amount_ru) === 700, {
    allocation: alloc[0],
  });
  record(ev, 'PG：cancel 写 1 条 run 级干预行（after=cancelled）', cancelInt.length === 1 && cancelInt[0]?.after_state === 'cancelled' && cancelInt[0]?.node_run_id === null, {
    cancelInt,
  });
  await shot(RUN_DIR, page, ev, 'r16-08-after-cancel-terminal');
  push(ev, '总结', 'PASS', { note: 'green baseline', falseGreenMode: FALSE_GREEN_MODE || 'off' });
});

// 断言失败时仍要留下证据（afterAll 也会写，但这里记录失败原因）。
test.afterEach(async ({ request }, testInfo) => {
  void request;
  if (testInfo.status !== testInfo.expectedStatus) {
    if (ev) fail(ev, '用例失败：' + testInfo.title, { status: testInfo.status, errors: testInfo.errors?.map((e) => e.message) });
  }
});
