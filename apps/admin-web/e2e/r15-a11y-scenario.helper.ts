/**
 * R15 编排页 a11y 验收共用场景：真 API/PG 造数 + 真浏览器登录 + 切 en。
 *
 * 拆出本文件只为守住 source-size 上限；断言仍是验收本体，不做任何 mock。
 */
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  type Evidence,
  type Json,
  mark,
  noteClick,
  push,
  record,
  shot as shotHelper,
  writeJson as writeJsonHelper,
} from './r13-evidence.helper';
import {
  RUN_DIR,
  RUN_TAG,
  apiCall,
  browserLoginAs,
  cjkAudit,
  dbCount,
  dbQuery,
  stack,
} from './r15-a11y.helper';

export interface R15Scenario {
  graphId: string;
  runId: string;
  traceId: string;
  spanId: string;
  nodeIds: string[];
  edgeIds: string[];
  nodeKeys: string[];
  aNodeRunId: string;
  bNodeRunId: string;
  bToken: number;
  adminUserId: number;
  graphName: string;
  reasonText: string;
}

/** 造数（真 API + 直连真 PG 补非根 node_run / trace span）并把清理函数登记给调用方。 */
export async function createR15Scenario(
  request: APIRequestContext,
  ev: Evidence,
  registerCleanup: (fn: () => Promise<void>) => void,
): Promise<R15Scenario> {

  let employeeId = '';
  let allocationId = '';
  let graphId = '';
  let runId = '';
  let traceId = '';
  let spanId = '';
  const nodeIds: string[] = [];
  const edgeIds: string[] = [];
  const nodeKeys: string[] = [];
  let aNodeRunId = '';
  let bNodeRunId = '';
  let bToken: number;
  let adminUserId: number;
  let cleaned = false;

  const graphName = `R15-a11y-graph-${RUN_TAG}`;
  const reasonText = 'R15 a11y acceptance stale token retry';
  const cleanupFixtures = async (): Promise<void> => {
    if (!stack || cleaned) return;
    cleaned = true;
    const steps: Json[] = [];
    const exec = async (label: string, sql: string, params: unknown[]) => {
      try {
        await dbQuery(sql, params);
        steps.push({ label, ok: true });
      } catch (error) {
        steps.push({ label, ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    };
    const nodeRunIds = [aNodeRunId, bNodeRunId].filter(Boolean);
    const leaseKeys = nodeRunIds.map((id) => `node:${id}`);
    if (runId) {
      await exec('orchestration_intervention', 'DELETE FROM "orchestration_intervention" WHERE "run_id" = $1::uuid', [runId]);
      await exec('orchestration_trace_span', 'DELETE FROM "orchestration_trace_span" WHERE "trace_id" = $1', [traceId]);
      if (nodeRunIds.length) {
        await exec('agent_run', 'DELETE FROM "agent_run" WHERE "node_run_id" = ANY($1::uuid[])', [nodeRunIds]);
      }
      if (nodeIds.length) {
        await exec('employee_node', 'DELETE FROM "employee_node" WHERE "node_id" = ANY($1::uuid[])', [nodeIds]);
      }
      await exec('orchestration_node_run', 'DELETE FROM "orchestration_node_run" WHERE "run_id" = $1::uuid', [runId]);
      await exec('orchestration_run', 'DELETE FROM "orchestration_run" WHERE "id" = $1::uuid', [runId]);
    }
    if (graphId) {
      await exec('orchestration_edge', 'DELETE FROM "orchestration_edge" WHERE "graph_id" = $1::uuid', [graphId]);
      await exec('orchestration_node', 'DELETE FROM "orchestration_node" WHERE "graph_id" = $1::uuid', [graphId]);
      await exec('orchestration_graph', 'DELETE FROM "orchestration_graph" WHERE "id" = $1::uuid', [graphId]);
    }
    if (leaseKeys.length) {
      await exec('resource_lease', 'DELETE FROM "resource_lease" WHERE "resource_key" = ANY($1::text[])', [leaseKeys]);
      await exec('resource_lease_counter', 'DELETE FROM "resource_lease_counter" WHERE "resource_key" = ANY($1::text[])', [leaseKeys]);
    }
    if (allocationId) await exec('budget_allocation', 'DELETE FROM "budget_allocation" WHERE "id" = $1::uuid', [allocationId]);
    if (employeeId) await exec('employee', 'DELETE FROM "employee" WHERE "id" = $1::uuid', [employeeId]);

    const residue: Json = {};
    try {
      residue.orchestration_graph = graphId
        ? await dbCount('SELECT COUNT(*)::int AS "n" FROM "orchestration_graph" WHERE "id" = $1::uuid', [graphId]) : 0;
      residue.orchestration_node = graphId
        ? await dbCount('SELECT COUNT(*)::int AS "n" FROM "orchestration_node" WHERE "graph_id" = $1::uuid', [graphId]) : 0;
      residue.orchestration_edge = graphId
        ? await dbCount('SELECT COUNT(*)::int AS "n" FROM "orchestration_edge" WHERE "graph_id" = $1::uuid', [graphId]) : 0;
      residue.orchestration_run = runId
        ? await dbCount('SELECT COUNT(*)::int AS "n" FROM "orchestration_run" WHERE "id" = $1::uuid', [runId]) : 0;
      residue.orchestration_node_run = runId
        ? await dbCount('SELECT COUNT(*)::int AS "n" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid', [runId]) : 0;
      residue.orchestration_intervention = runId
        ? await dbCount('SELECT COUNT(*)::int AS "n" FROM "orchestration_intervention" WHERE "run_id" = $1::uuid', [runId]) : 0;
      residue.orchestration_trace_span = traceId
        ? await dbCount('SELECT COUNT(*)::int AS "n" FROM "orchestration_trace_span" WHERE "trace_id" = $1', [traceId]) : 0;
      residue.resource_lease = leaseKeys.length
        ? await dbCount('SELECT COUNT(*)::int AS "n" FROM "resource_lease" WHERE "resource_key" = ANY($1::text[])', [leaseKeys]) : 0;
      residue.resource_lease_counter = leaseKeys.length
        ? await dbCount('SELECT COUNT(*)::int AS "n" FROM "resource_lease_counter" WHERE "resource_key" = ANY($1::text[])', [leaseKeys]) : 0;
      residue.budget_allocation = allocationId
        ? await dbCount('SELECT COUNT(*)::int AS "n" FROM "budget_allocation" WHERE "id" = $1::uuid', [allocationId]) : 0;
      residue.employee = employeeId
        ? await dbCount('SELECT COUNT(*)::int AS "n" FROM "employee" WHERE "id" = $1::uuid', [employeeId]) : 0;
    } catch (error) {
      residue.error = error instanceof Error ? error.message : String(error);
    }
    const allZero = Object.values(residue).every((v) => Number(v) === 0);
    push(ev, '清理复查：零残留', allZero ? 'PASS' : 'FAIL', residue);
    writeJsonHelper(RUN_DIR, 'cleanup.json', {
      at: new Date().toISOString(),
      ids: { graphId, nodeIds, edgeIds, runId, traceId, spanId, aNodeRunId, bNodeRunId, employeeId, allocationId },
      steps,
      residue,
      allZero,
    });
  };

  registerCleanup(cleanupFixtures);

  try {
    // ── 0. API 真登录 ADMIN + profile ──────────────────────────────────────
    mark('phase 0: api login');
    const login = await apiCall<{ accessToken?: string }>(
      request, 'POST', '/auth/login', undefined,
      { username: 'admin', password: stack!.adminPassword },
    );
    const token = login.body?.accessToken ?? '';
    record(ev, '[setup] API：ADMIN 真登录', (login.status === 200 || login.status === 201) && !!token, {
      status: login.status, url: login.url,
    });
    const profile = await apiCall<Json>(request, 'GET', '/auth/profile', token);
    adminUserId = Number(profile.body?.id ?? 0);
    record(ev, '[setup] API：GET /auth/profile 取 admin userId', profile.status === 200 && adminUserId > 0, {
      status: profile.status, adminUserId, role: profile.body?.role,
    });

    // ── 1. 真 API 造 2 节点 1 边图（英文 fixture）+ run + failed 节点事实 ──
    mark('phase 1: graph + run fixtures');
    const employee = await apiCall<{ id?: string }>(
      request, 'POST', '/employees', token,
      { name: `R15 owner ${RUN_TAG}`, title: 'R15 a11y acceptance workstation' },
    );
    employeeId = String(employee.body?.id ?? '');
    record(ev, '[setup] API：POST /employees 造英文归属员工', employee.status === 201 && !!employeeId, { status: employee.status, employeeId });

    const graph = await apiCall<{ id?: string }>(
      request, 'POST', '/orchestration-graphs', token,
      {
        name: graphName, version: 1, ownerEmployeeId: employeeId,
        dedupeKey: `r15-a11y-${RUN_TAG}`, spec: { source: 'r15-orchestration-a11y-e2e' },
      },
    );
    graphId = String(graph.body?.id ?? '');
    record(ev, '[setup] API：POST /orchestration-graphs 造英文图', graph.status === 201 && !!graphId, { status: graph.status, graphId, graphName });

    for (const [suffix, nodeType] of [['a', 'script'], ['b', 'employee_node']] as const) {
      const nodeKey = `r15-${suffix}-${RUN_TAG}`;
      nodeKeys.push(nodeKey);
      const node = await apiCall<{ id?: string }>(
        request, 'POST', `/orchestration-graphs/${graphId}/nodes`, token,
        { nodeKey, nodeType, config: { marker: nodeKey }, maxAttempts: 3 },
      );
      nodeIds.push(String(node.body?.id ?? ''));
      record(ev, `[setup] API：POST 节点 ${nodeKey} (${nodeType})`, node.status === 201 && !!node.body?.id, {
        status: node.status, nodeId: node.body?.id, nodeKey, nodeType,
      });
    }
    const edge = await apiCall<{ id?: string }>(
      request, 'POST', `/orchestration-graphs/${graphId}/edges`, token,
      { fromNodeId: nodeIds[0], toNodeId: nodeIds[1], branchKey: `r15-edge-${RUN_TAG}`, condition: { stage: 'r15' } },
    );
    edgeIds.push(String(edge.body?.id ?? ''));
    record(ev, '[setup] API：POST 边 A→B', edge.status === 201 && !!edge.body?.id, { status: edge.status, edgeId: edge.body?.id });

    traceId = `r15-a11y-trace-${RUN_TAG}`;
    const run = await apiCall<{ id?: string; traceId?: string; nodeRuns?: Json[] }>(
      request, 'POST', `/orchestration-graphs/${graphId}/runs`, token,
      {
        graphVersion: 1,
        rootWorkItemId: randomUUID(),
        idempotencyKey: `r15-a11y-run-${RUN_TAG}`,
        traceId,
        contextSnapshot: { source: 'r15-orchestration-a11y-e2e' },
      },
    );
    runId = String(run.body?.id ?? '');
    const rootNodeRun = (run.body?.nodeRuns ?? []).find((nr) => nr?.nodeId === nodeIds[0]);
    aNodeRunId = String(rootNodeRun?.id ?? '');
    record(ev, '[setup] API：POST startRun（根 node_run created）',
      run.status === 201 && !!runId && !!aNodeRunId && rootNodeRun?.state === 'created', {
        status: run.status, runId, traceId, aNodeRunId, rootState: rootNodeRun?.state,
      });

    bNodeRunId = randomUUID();
    await dbQuery(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq","dedupe_key")
       VALUES ($1::uuid,$2::uuid,$3::uuid,'created',1,'{}'::jsonb,0,$4)`,
      [bNodeRunId, runId, nodeIds[1], `${runId}:${nodeIds[1]}`],
    );
    const now = Date.now();
    const alloc = await apiCall<{ id?: string }>(
      request, 'POST', '/employee-budget-allocations', token,
      {
        scope: 'employee', scopeId: employeeId, amountRu: 1000,
        periodStart: new Date(now - 3600_000).toISOString(), periodEnd: new Date(now + 86400_000).toISOString(),
      },
    );
    allocationId = String(alloc.body?.id ?? '');
    record(ev, '[setup] API：预算分配 + PG 补 B 节点 created 事实行', alloc.status === 201 && !!allocationId, {
      status: alloc.status, allocationId, bNodeRunId,
    });
    await apiCall<Json>(request, 'POST', `/employee-budget-allocations/${allocationId}/reserve`, token, { amountRu: 100 });
    await dbQuery(
      'UPDATE "orchestration_node_run" SET "budget_allocation_id" = $1::uuid WHERE "id" = ANY($2::uuid[])',
      [allocationId, [aNodeRunId, bNodeRunId]],
    );
    const claimB = await apiCall<Json>(request, 'POST', `/orchestration-node-runs/${bNodeRunId}/claim`, token);
    bToken = Number(claimB.body?.fencingToken ?? 0);
    const startB = await apiCall<Json>(
      request, 'POST', `/orchestration-node-runs/${bNodeRunId}/start`, token,
      { workItemId: randomUUID(), employeeId, fencingToken: bToken },
    );
    const completeB = await apiCall<Json>(
      request, 'POST', `/orchestration-node-runs/${bNodeRunId}/complete`, token,
      { state: 'failed', errorCode: 'R15_SIMULATED_FAILURE', result: { note: 'r15 a11y e2e' } },
    );
    record(ev, '[setup] API：B claim→start→complete(failed)，保留在途租约用于 409 错误条',
      claimB.status === 200 && bToken > 0 && startB.status === 200 && completeB.status === 200
        && completeB.body?.state === 'failed', {
        claimStatus: claimB.status, fencingToken: bToken, startStatus: startB.status, completeStatus: completeB.status, state: completeB.body?.state,
      });

    spanId = `r15-span-${RUN_TAG}`;
    await dbQuery(
      `INSERT INTO "orchestration_trace_span"
         ("trace_id","span_id","run_id","kind","payload","started_at","ended_at")
       VALUES ($1,$2,$3,'node.start',$4::jsonb, now() - interval '1 second', now())`,
      [traceId, spanId, runId, JSON.stringify({ marker: `r15-a11y-${RUN_TAG}` })],
    );
    record(ev, '[setup] 直连真 PG 插入 trace span（node.start）', true, { traceId, spanId });

    // ── 2. 真浏览器登录（zh）→ 列表页 ─────────────────────────────────────
  } finally {
    // 造数失败也保留已登记的清理函数：调用方在 finally 里回收 fixture。
  }

  return {
    graphId, runId, traceId, spanId, nodeIds, edgeIds, nodeKeys,
    aNodeRunId, bNodeRunId, bToken, adminUserId, graphName, reasonText,
  };
}

/** 真浏览器登录（zh 初始态）→ 真点击顶栏语言按钮切 en → 断言英文与无 CJK 泄漏。 */
export async function loginZhAndSwitchToEn(
  page: Page,
  ev: Evidence,
  scenario: R15Scenario,
): Promise<void> {
    mark('phase 2: browser login zh');
    await browserLoginAs(page, ev, 'admin', stack!.adminPassword, /^(admin|ADMIN)$/);

    noteClick(ev, 'goto /orchestration-graphs（zh 初始态）', { url: `${stack!.webUrl}/orchestration-graphs` });
    await page.goto(`${stack!.webUrl}/orchestration-graphs`);
    await expect(page.getByTestId('orch-list-page')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('orch-list-content')).toBeVisible({ timeout: 25_000 });
    const zhHeading = await page.locator('[data-testid="orch-list-page"] h1').textContent();
    record(ev, '[setup] 初始语言为 zh（真实登录后列表标题「编排图」）', (zhHeading ?? '').includes('编排图'), {
      zhHeading,
      lang: await page.evaluate(() => document.documentElement.lang),
    });

    // ── 3. en：真点击语言切换按钮 → 英文 + 无 CJK 泄漏 ────────────────────
    mark('phase 3: switch to en via real lang-toggle');
    noteClick(ev, 'click lang-toggle（顶栏语言切换）');
    await page.getByTestId('lang-toggle').click();
    await expect.poll(
      async () => page.evaluate(() => localStorage.getItem('autoflow-lang')),
      { timeout: 10_000 },
    ).toBe('en');
    await expect(page.locator('[data-testid="orch-list-page"] h1')).toHaveText('Orchestration graphs', { timeout: 10_000 });
    const enListHeading = await page.locator('[data-testid="orch-list-page"] h1').textContent();
    const enListMeta = await page.evaluate(() => ({
      lang: document.documentElement.lang,
      stored: localStorage.getItem('autoflow-lang'),
      themeMode: (() => {
        try {
          return JSON.parse(localStorage.getItem('autoflow-theme') ?? '{}')?.state?.mode ?? '';
        } catch {
          return '';
        }
      })(),
    }));
    const listKeyLabels = {
      description: await page.locator('[data-testid="orch-list-page"] header p').textContent(),
      openById: await page.locator('[data-testid="orch-list-page"] input').getAttribute('aria-label'),
      openPlaceholder: await page.locator('[data-testid="orch-list-page"] input').getAttribute('placeholder'),
      openBtn: await page.getByTestId('orch-open-by-id').textContent(),
      refreshBtn: await page.getByTestId('orch-refresh').textContent(),
      createBtn: await page.getByTestId('orch-create-open').textContent(),
      headers: await page.locator('[data-testid="orch-list-content"] thead th').allTextContents(),
      total: await page.locator('.acf-orch-total').textContent(),
    };
    record(ev, '[en] 真点击语言按钮切到 English（localStorage autoflow-lang=en + html lang=en + 关键标签/按钮英文）',
      enListHeading === 'Orchestration graphs'
        && enListMeta.lang === 'en' && enListMeta.stored === 'en'
        && listKeyLabels.description === 'View graphs, track runs and handle nodes that need attention.'
        && listKeyLabels.openById === 'Open by ID'
        && listKeyLabels.openPlaceholder === 'Enter a graph ID'
        && (listKeyLabels.openBtn ?? '').trim() === 'Open'
        && (listKeyLabels.refreshBtn ?? '').trim() === 'Refresh'
        && (listKeyLabels.createBtn ?? '').trim() === 'Create graph'
        && JSON.stringify(listKeyLabels.headers) === JSON.stringify(['Name', 'Version', 'Status', 'Dedupe key', 'Updated at'])
        && (listKeyLabels.total ?? '').includes('1 graphs'), {
        enListHeading, enListMeta, listKeyLabels,
      });

    // 语言切换 toast 是切换瞬间的可见反馈：按目标语言播报（旧闭包 t 会残留中文），
    // 等它自动消失后再做整页 CJK 扫描（页面本体也必须干净）。
    const cjkRe = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;
    let toastText = '';
    try {
      const toast = page.locator('.ant-message-notice').first();
      await toast.waitFor({ state: 'visible', timeout: 3_000 });
      toastText = ((await toast.textContent()) ?? '').replace(/\s+/g, ' ').trim();
    } catch {
      // 3s 内未出现（例如被更早的断言窗口吞掉）：按空串继续，由下面的断言判定。
    }
    record(ev, '[en] 语言切换 toast 用目标语言播报（英文、无 CJK）',
      toastText.includes('Interface language switched to English') && !cjkRe.test(toastText), {
        toastText,
      });
    if (toastText) {
      await expect.poll(
        async () => page.locator('.ant-message-notice').count(),
        { timeout: 10_000 },
      ).toBe(0);
    }

    const graphCellText = await page.getByTestId('orch-graph-open').first().textContent();
    record(ev, '[en] 列表首行图名就是英文 fixture 名（造数名不含中文）',
      (graphCellText ?? '').trim() === scenario.graphName, {
        graphCellText, graphName: scenario.graphName,
      });

    const listCjk = await cjkAudit(page);
    record(ev, '[en] 列表页可见文案与 aria-label/title/placeholder 无 CJK 泄漏（含 document.title）',
      listCjk.leakCount === 0 && listCjk.htmlLang === 'en'
        && !cjkRe.test(String(listCjk.title ?? ''))
        && String(listCjk.title ?? '').includes('AutoCodeFlow'), {
        ...listCjk,
        toastText,
      });
    await shotHelper(RUN_DIR, page, ev, 'r15-01-list-en-light');

    // 刷新验证 en 持久化（autoflow-lang 生效）
    await page.reload();
    await expect(page.getByTestId('orch-list-page')).toBeVisible({ timeout: 25_000 });
    await expect(page.locator('[data-testid="orch-list-page"] h1')).toHaveText('Orchestration graphs', { timeout: 15_000 });
    const afterReloadEn = await page.evaluate(() => ({
      lang: document.documentElement.lang,
      stored: localStorage.getItem('autoflow-lang'),
    }));
    record(ev, '[en] 刷新后仍为 English（localStorage 持久化生效）',
      afterReloadEn.lang === 'en' && afterReloadEn.stored === 'en', afterReloadEn);

    // ── 4. 键盘 Tab+Enter 打开图详情 ──────────────────────────────────────
}
