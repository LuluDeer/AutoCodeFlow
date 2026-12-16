/**
 * 真栈浏览器 L4 验收（真 Chromium + 真 admin-api dist + 真 PG/Redis）。
 * CI：admin-web-e2e-authoritative job，`npx playwright test --config=playwright.r11-orchestration.config.ts`；
 * 本机手工执行同命令（独立一次性 PG 库 + 自有 api/vite 进程）。
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- e2e 证据/响应形状逐点不同，宽松 JSON 面是刻意的 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { startR10Stack } from './r10-stack.helper';

/**
 * R11 · 第十一批「编排图路径」真浏览器验收（浏览器/真机级）。
 *
 * 路径：真 Chromium 登录 ADMIN → POST /api/orchestration-graphs 造 1 张图
 * （2 节点 + 1 边，全部走真 admin-api 写入）→ /orchestration-graphs 列表回回显
 * → 从列表点进详情，断言 SVG DAG 的 node/edge 真渲染 → 造 1 个 run 并直接向真 PG
 * 插入 1 条 trace span 事实行 → 详情页 trace 时间线显示该 span → 清理图/run/span。
 *
 * 栈：复用 e2e/r10-stack.helper.ts 的 startR10Stack（独立真 PG 库 + docker Redis +
 * 真 admin-api dist + vite preview 生产包 + Playwright Chromium），不启动 mock、
 * 不 page.route，被测页面/后端/其它 spec 一律不改。
 */
type Json = Record<string, any>;
type Stack = Awaited<ReturnType<typeof startR10Stack>>;

const RUN_DIR = process.env.ACF_R11_RUN_DIR ?? '/tmp/acf-browser-r11-graph';
/** 反假绿：tautology 模式把「DAG 节点可见」断言改成恒真，并由 fail-closed 守卫强制转红。 */
const FALSE_GREEN_MODE = process.env.ACF_R11_FALSE_GREEN ?? '';
const TAUTOLOGY_PROBE = FALSE_GREEN_MODE === 'tautology';
const RUN_TAG = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

const apiDir = fileURLToPath(new URL('../../admin-api', import.meta.url));
const apiRequire = createRequire(join(apiDir, 'package.json'));
const { Client } = apiRequire('pg');
const databaseEnvPath = join(apiDir, '.env');

interface AssertionRecord {
  name: string;
  status: 'PASS' | 'FAIL';
  detail: Json;
  at: string;
}

interface Evidence {
  file: string;
  path: string;
  url: string;
  apiUrl: string;
  webUrl: string;
  database: string;
  browser: string;
  startedAt: string;
  finishedAt?: string;
  assertions: AssertionRecord[];
  screenshots: string[];
  gaps: string[];
}

let stack: Stack | undefined;
let bootError: string | undefined;
const evidences = new Map<string, Evidence>();

function mkdir(): void {
  mkdirSync(RUN_DIR, { recursive: true });
}

function writeJson(name: string, value: unknown): void {
  mkdir();
  writeFileSync(join(RUN_DIR, name), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function createEvidence(file: string, path: string, url = ''): Evidence {
  const ev: Evidence = {
    file,
    path,
    url,
    apiUrl: stack?.apiUrl ?? '',
    webUrl: stack?.webUrl ?? '',
    database: stack?.database ?? '',
    browser: 'Playwright bundled Chromium (real browser, no page.route/mock)',
    startedAt: new Date().toISOString(),
    assertions: [],
    screenshots: [],
    gaps: [],
  };
  evidences.set(file, ev);
  return ev;
}

function push(ev: Evidence, name: string, status: 'PASS' | 'FAIL', detail: Json): void {
  ev.assertions.push({ name, status, detail, at: new Date().toISOString() });
}

function record(ev: Evidence, name: string, ok: boolean, detail: Json = {}): void {
  push(ev, name, ok ? 'PASS' : 'FAIL', detail);
  expect(ok, `${name}；evidence=${JSON.stringify(detail)}`).toBe(true);
}

function fail(ev: Evidence, name: string, detail: Json): void {
  push(ev, name, 'FAIL', detail);
}

async function shot(page: Page, ev: Evidence, name: string): Promise<void> {
  mkdir();
  const file = join(RUN_DIR, `${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  ev.screenshots.push(file);
}

async function apiCall<T = Json>(
  request: APIRequestContext,
  method: 'GET' | 'POST',
  path: string,
  token?: string,
  data?: Json,
): Promise<{ status: number; body: T; raw: Json; url: string }> {
  const url = `${stack!.apiUrl}/api${path}`;
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const options = { headers, ...(data === undefined ? {} : { data }) };
  const resp = method === 'GET' ? await request.get(url, options) : await request.post(url, options);
  const text = await resp.text().catch(() => '');
  let parsed: Json;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { parseError: text.slice(0, 300) };
  }
  return {
    status: resp.status(),
    body: ((parsed?.data ?? parsed) as T),
    raw: parsed,
    url: resp.url(),
  };
}

function rowsOf(body: unknown): Json[] {
  const outer = (body && typeof body === 'object' ? body : {}) as Json;
  const data = outer.data ?? outer;
  const rows = Array.isArray(data) ? data : data?.data ?? data?.items ?? data?.list;
  return Array.isArray(rows) ? rows as Json[] : [];
}

/** 直连真 PG 写/查 span（后端 P4-A 只读 trace，没有 span 写端点）。 */
async function dbQuery<T extends Json = Json>(sql: string, params: unknown[] = []): Promise<T[]> {
  const source = existsSync(databaseEnvPath) ? parse(readFileSync(databaseEnvPath)) : {};
  const client = new Client({
    host: process.env.DB_HOST ?? source.DB_HOST ?? '127.0.0.1',
    port: Number(process.env.DB_PORT ?? source.DB_PORT ?? 5432),
    user: process.env.DB_USERNAME ?? source.DB_USERNAME ?? 'postgres',
    password: process.env.DB_PASSWORD ?? source.DB_PASSWORD,
    database: stack!.database,
    connectionTimeoutMillis: 5_000,
  });
  await client.connect();
  try {
    const result: { rows: T[] } = await client.query(sql, params);
    return result.rows;
  } finally {
    await client.end();
  }
}

async function apiLogin(request: APIRequestContext, ev: Evidence): Promise<string> {
  const resp = await apiCall<{ accessToken?: string }>(
    request, 'POST', '/auth/login', undefined,
    { username: 'admin', password: stack!.adminPassword },
  );
  const ok = (resp.status === 200 || resp.status === 201) && !!resp.body?.accessToken;
  record(ev, 'ADMIN 真实 API 登录', ok, { status: resp.status, url: resp.url });
  return resp.body.accessToken!;
}

async function browserLogin(page: Page, ev: Evidence): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('autoflow-lang', 'zh');
  });
  await page.goto(`${stack!.webUrl}/login`);
  await page.getByRole('textbox', { name: '用户名' }).fill('admin');
  await page.getByRole('textbox', { name: '密码' }).fill(stack!.adminPassword);
  await page.locator('form button[type="submit"]').click();
  await expect.poll(() => page.url(), { timeout: 30_000 }).not.toContain('/login');
  await expect.poll(
    async () => page.evaluate(() => localStorage.getItem('autoflow-auth')),
    { timeout: 30_000 },
  ).toBeTruthy();
  // 登录响应未带回 role 时先落 `/`，由 MainLayout 拉 /auth/profile 再写回 store。
  const readRole = async (): Promise<string> => {
    const raw = await page.evaluate(() => localStorage.getItem('autoflow-auth'));
    try {
      return String(JSON.parse(raw ?? '{}')?.state?.user?.role ?? '');
    } catch {
      return '';
    }
  };
  await expect.poll(readRole, { timeout: 30_000 }).toMatch(/^(admin|ADMIN)$/);
  const role = await readRole();
  const authRaw = await page.evaluate(() => localStorage.getItem('autoflow-auth'));
  record(ev, '浏览器真实登录 ADMIN', ['admin', 'ADMIN'].includes(role), {
    url: page.url(),
    role,
    hasToken: !!authRaw,
  });
}

test.beforeAll(async () => {
  mkdir();
  try {
    stack = await startR10Stack({
      apiPort: process.env.ACF_R11_API_PORT ?? '3143',
      webPort: process.env.ACF_R11_WEB_PORT ?? '5199',
    });
  } catch (error) {
    bootError = error instanceof Error ? error.message : String(error);
    writeJson('stack-error.json', { at: new Date().toISOString(), error: bootError });
    throw error;
  }
  writeJson('stack.json', {
    at: new Date().toISOString(),
    apiUrl: stack.apiUrl,
    webUrl: stack.webUrl,
    database: stack.database,
    admin: 'admin',
    note: '独立真库 + docker Redis + 真 admin-api dist + vite preview 生产包 + Playwright Chromium',
  });
});

// eslint-disable-next-line no-empty-pattern -- Playwright hook 首参必须是对象解构
test.afterEach(async ({}, testInfo) => {
  for (const [key, ev] of evidences.entries()) {
    if (!key.includes(testInfo.title)) continue;
    ev.finishedAt = new Date().toISOString();
    writeJson(ev.file, ev);
  }
});

test.afterAll(async () => {
  try {
    await stack?.cleanup();
  } catch (error) {
    writeJson('stack-cleanup-error.json', {
      at: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error),
    });
  }
  writeJson('run-summary.json', {
    at: new Date().toISOString(),
    runTag: RUN_TAG,
    apiPort: process.env.ACF_R11_API_PORT ?? '3143',
    webPort: process.env.ACF_R11_WEB_PORT ?? '5199',
    bootError,
    stackBooted: !!stack,
    falseGreenMode: FALSE_GREEN_MODE,
  });
});

test('R11-1 真栈编排图：建图(2节点1边) → 列表回显 → SVG DAG → run+span → trace 时间线', async ({
  page,
  request,
}, testInfo) => {
  const listUrl = `${stack!.webUrl}/orchestration-graphs`;
  const ev = createEvidence('evidence-orchestration.json', testInfo.title, listUrl);

  const graphName = `R11-orch-${RUN_TAG}`;
  const dedupeKey = `r11-orch-${RUN_TAG}`;
  const spanId = `r11-span-${RUN_TAG}`;
  const traceId = `r11-trace-${RUN_TAG}`;
  let graphId: string | undefined;
  let runId: string | undefined;
  let spanInserted = false;
  let cleaned = false;

  const cleanupFixtures = async (): Promise<void> => {
    if (!stack || cleaned) return;
    cleaned = true;
    const steps: string[] = [];
    if (spanInserted) {
      await dbQuery(`DELETE FROM "orchestration_trace_span" WHERE "span_id" = $1`, [spanId]);
      const remaining = await dbQuery(`SELECT 1 FROM "orchestration_trace_span" WHERE "span_id" = $1`, [spanId]);
      steps.push(`span deleted, remaining rows=${remaining.length}`);
    }
    if (runId) {
      await dbQuery(`DELETE FROM "orchestration_run" WHERE "id" = $1`, [runId]);
      const remaining = await dbQuery(`SELECT 1 FROM "orchestration_run" WHERE "id" = $1`, [runId]);
      steps.push(`run ${runId} deleted, remaining rows=${remaining.length}`);
    }
    if (graphId) {
      await dbQuery(`DELETE FROM "orchestration_graph" WHERE "id" = $1`, [graphId]);
      const remaining = await dbQuery(`SELECT 1 FROM "orchestration_graph" WHERE "id" = $1`, [graphId]);
      steps.push(`graph ${graphId} deleted, remaining rows=${remaining.length}`);
    }
    ev.gaps.push(`fixture cleanup: ${steps.length ? steps.join('; ') : 'nothing created'}`);
    writeJson('cleanup.json', { at: new Date().toISOString(), graphId, runId, spanId, steps });
  };

  try {
    const token = await apiLogin(request, ev);

    // ── 1. 真 API 造员工（图的 ownerEmployeeId；DDL 无 FK，但用真行更贴近事实）──
    const employee = await apiCall<{ id?: string }>(
      request, 'POST', '/employees', token,
      { name: `R11-owner-${RUN_TAG}`, title: 'L4 编排图验收工位' },
    );
    const ownerEmployeeId = employee.body?.id;
    record(ev, '真 API 造图归属员工', employee.status === 201 && !!ownerEmployeeId, {
      status: employee.status,
      ownerEmployeeId,
    });

    // ── 2. POST /api/orchestration-graphs 造图 ──
    const graph = await apiCall<{ id?: string }>(
      request, 'POST', '/orchestration-graphs', token,
      { name: graphName, version: 1, ownerEmployeeId, dedupeKey, spec: { source: 'r11-e2e' } },
    );
    graphId = graph.body?.id;
    record(ev, 'POST /api/orchestration-graphs 造真图', graph.status === 201 && !!graphId, {
      status: graph.status,
      graphId,
      name: graphName,
      dedupeKey,
    });

    // ── 3. 2 节点 + 1 边（全部真 API 写入）──
    const nodeKeys = [`r11-start-${RUN_TAG}`, `r11-end-${RUN_TAG}`];
    const nodeIds: string[] = [];
    for (const nodeKey of nodeKeys) {
      const node = await apiCall<{ id?: string }>(
        request, 'POST', `/orchestration-graphs/${graphId}/nodes`, token,
        { nodeKey, nodeType: 'script', config: { marker: nodeKey } },
      );
      nodeIds.push(String(node.body?.id ?? ''));
      record(ev, `真 API 造节点 ${nodeKey}`, node.status === 201 && !!node.body?.id, {
        status: node.status,
        nodeId: node.body?.id,
        nodeKey,
      });
    }
    const branchKey = `r11-branch-${RUN_TAG}`;
    const edge = await apiCall<{ id?: string }>(
      request, 'POST', `/orchestration-graphs/${graphId}/edges`, token,
      { fromNodeId: nodeIds[0], toNodeId: nodeIds[1], branchKey, condition: { stage: 'r11' } },
    );
    record(ev, '真 API 造 1 条边', edge.status === 201 && !!edge.body?.id, {
      status: edge.status,
      edgeId: edge.body?.id,
      fromNodeId: nodeIds[0],
      toNodeId: nodeIds[1],
      branchKey,
    });

    const detailUrl = `${stack!.webUrl}/orchestration-graphs/${graphId}`;
    ev.url = detailUrl;

    // ── 4. 真浏览器登录 ADMIN ──
    await browserLogin(page, ev);

    // ── 5. 列表页回回显（真 GET 请求 + DOM 真行）──
    const listHit = page.waitForRequest(
      (r) => r.method() === 'GET' && /\/api\/orchestration-graphs(?:[?#]|$)/.test(r.url()),
      { timeout: 20_000 },
    );
    await page.goto(listUrl);
    await listHit;
    await expect(page.getByTestId('orch-list-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('orch-list-content')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('orch-list-error')).toHaveCount(0);
    const graphRow = page.getByTestId('orch-graph-open').filter({ hasText: graphName });
    await expect(graphRow).toHaveCount(1, { timeout: 20_000 });
    record(ev, '/orchestration-graphs 列表回显真图', true, {
      url: page.url(),
      graphName,
      domRows: await page.getByTestId('orch-graph-open').count(),
    });
    await shot(page, ev, 'r11-01-orch-list');

    // ── 6. 从列表点进详情 ──
    await graphRow.click();
    await expect(page).toHaveURL(new RegExp(`/orchestration-graphs/${graphId}(?:[?#]|$)`), { timeout: 10_000 });
    await expect(page.getByTestId('orch-detail-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('orch-detail-error')).toHaveCount(0);
    record(ev, '列表点击进入图详情', true, { url: page.url(), graphId });

    // ── 7. SVG DAG 节点/边真渲染（反假绿的目标断言）──
    await expect(page.getByTestId('orch-dag')).toBeVisible({ timeout: 20_000 });
    const dag = page.getByTestId('orch-dag');
    await expect(dag.locator('svg[role="img"]')).toHaveCount(1);
    await expect(dag.getByTestId('orch-nodes')).toBeVisible();
    await expect(dag.getByTestId('orch-edges')).toBeVisible();
    const nodeCount = await dag.getByTestId('orch-node').count();
    const edgeCount = await dag.getByTestId('orch-edge').count();
    const nodeKeysInDom = await dag.getByTestId('orch-node').evaluateAll(
      (els) => els.map((el) => el.getAttribute('data-node-key')),
    );
    const branchKeysInDom = await dag.getByTestId('orch-edge').evaluateAll(
      (els) => els.map((el) => el.getAttribute('data-branch-key')),
    );
    // tautology 模式：把「DAG 节点可见」改成恒真（TAUTOLOGY_PROBE || ...），
    // 随后的 fail-closed 守卫必须把该轮转红。
    const dagVisible = TAUTOLOGY_PROBE || (nodeCount === 2 && edgeCount === 1
      && nodeKeys.every((key) => nodeKeysInDom.includes(key))
      && branchKeysInDom.includes(branchKey));
    record(ev, 'SVG DAG 节点/边按 testid 真渲染', dagVisible, {
      nodeCount,
      edgeCount,
      nodeKeysExpected: nodeKeys,
      nodeKeysInDom,
      branchKeyExpected: branchKey,
      branchKeysInDom,
      tautology: TAUTOLOGY_PROBE,
    });
    await shot(page, ev, 'r11-02-orch-dag');

    if (TAUTOLOGY_PROBE) {
      // 反假绿证据：恒真断言已生效，但 fail-closed 守卫强制 RED，禁止假绿报告。
      writeJson('anti-false-green.json', {
        at: new Date().toISOString(),
        mode: 'tautology',
        changedAssertion: 'SVG DAG 节点/边按 testid 真渲染',
        changedTo: 'TAUTOLOGY_PROBE || (nodeCount === 2 && edgeCount === 1 && ...)',
        expected: 'RED',
        observed: 'RED (fail-closed guard after tautological assertion)',
        tautologyAssertionRecorded: 'PASS (vacuous)',
        note: '恒真开关触发 fail-closed 守卫；Playwright 退出码必须为 1，禁止假绿。',
      });
      record(ev, '反假绿 fail-closed：恒真模式必须转红', false, { mode: FALSE_GREEN_MODE });
    }

    // ── 8. 造 run（真 API 写面）──
    const rootWorkItemId = randomUUID();
    const run = await apiCall<{ id?: string; traceId?: string }>(
      request, 'POST', '/orchestration-runs', token,
      {
        graphId,
        graphVersion: 1,
        rootWorkItemId,
        idempotencyKey: `r11-run-${RUN_TAG}`,
        traceId,
        contextSnapshot: { source: 'r11-e2e' },
      },
    );
    runId = run.body?.id;
    record(ev, '真 API 造 run', run.status === 201 && !!runId && run.body?.traceId === traceId, {
      status: run.status,
      runId,
      traceId: run.body?.traceId,
      rootWorkItemId,
    });

    // ── 9. 直连真 PG 插 1 条 trace span 事实行并按 trace_id 回读 ──
    await dbQuery(
      `INSERT INTO "orchestration_trace_span"
         ("trace_id","span_id","run_id","kind","payload","started_at","ended_at")
       VALUES ($1,$2,$3,'graph.start',$4::jsonb, now(), now())`,
      [traceId, spanId, runId, JSON.stringify({ marker: `r11-e2e-${RUN_TAG}` })],
    );
    spanInserted = true;
    const spanRows = await dbQuery<{ span_id: string; trace_id: string }>(
      `SELECT "span_id", "trace_id" FROM "orchestration_trace_span" WHERE "trace_id" = $1 AND "span_id" = $2`,
      [traceId, spanId],
    );
    record(ev, '真 PG 插入并回读 trace span 事实行', spanRows.length === 1, {
      rows: spanRows,
      spanId,
      traceId,
      runId,
    });

    // ── 10. 深链 runId 重新进详情，trace 时间线显示该 span（真 GET /trace）──
    const traceHit = page.waitForResponse(
      (r) => r.request().method() === 'GET'
        && new RegExp(`/api/orchestration-runs/[^/]+/trace(?:\\?|$)`).test(r.url())
        && r.status() === 200,
      { timeout: 20_000 },
    );
    await page.goto(`${detailUrl}?runId=${runId}`);
    const traceResp = await traceHit;
    await expect(page.getByTestId('orch-detail-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('orch-trace-panel')).toBeVisible({ timeout: 20_000 });
    const runItem = page.locator(`[data-testid="orch-run-item"][data-run-id="${runId}"]`);
    await expect(runItem).toHaveCount(1, { timeout: 20_000 });
    record(ev, 'trace 面板触发真 GET /orchestration-runs/:id/trace', true, {
      url: traceResp.url(),
      status: traceResp.status(),
      runId,
    });

    await expect(page.getByTestId('orch-trace-timeline')).toBeVisible({ timeout: 20_000 });
    const spanItem = page.getByTestId('orch-trace-span').filter({ hasText: spanId });
    await expect(spanItem).toHaveCount(1, { timeout: 20_000 });
    const traceApi = await apiCall<Json[]>(request, 'GET', `/orchestration-runs/${runId}/trace`, token);
    record(ev, 'UI trace 时间线显示真 span', traceApi.status === 200 && rowsOf(traceApi.body).some(
      (row) => row?.spanId === spanId,
    ), {
      status: traceApi.status,
      apiSpans: rowsOf(traceApi.body).map((row) => row?.spanId),
      spanId,
      domSpanCount: await page.getByTestId('orch-trace-span').count(),
    });
    await shot(page, ev, 'r11-03-orch-trace');

    if (!TAUTOLOGY_PROBE) {
      writeJson('anti-false-green.json', {
        at: new Date().toISOString(),
        mode: 'green-baseline',
        note: '正常验收轮次；恒真反证需带 ACF_R11_FALSE_GREEN=tautology 单独运行，且必须 RED。',
      });
    }
    ev.gaps.push('仅 Chromium；图/节点/边/run 经真 API 写入，span 经直连真 PG 写入（后端无 span 写端点）；无 page.route / mock；fixture 在 finally 内显式删除，独立真库在 stack.cleanup 中整体回收。');
  } catch (error) {
    fail(ev, '用例执行', { error: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    try {
      await cleanupFixtures();
    } catch (error) {
      ev.gaps.push(`fixture 清理失败：${error instanceof Error ? error.message : String(error)}`);
    }
    ev.finishedAt = new Date().toISOString();
    writeJson(ev.file, ev);
  }
});
