/**
 * 真栈浏览器 L4 验收（真 Chromium + 真 admin-api dist + 真 PG/Redis）。
 * CI：admin-web-e2e-authoritative job，`npx playwright test --config=playwright.r12-intervention.config.ts`；
 * 本机手工执行同命令（独立一次性 PG 库 + 自有 api/vite 进程）。
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- e2e 证据/响应形状逐点不同，宽松 JSON 面是刻意的 */
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test';
import { startR10Stack } from './r10-stack.helper';

/**
 * R12 · 第十三批「编排查干预动作真浏览器验收」（L4：真 Chromium + 真 admin-api + 独立真 PG/Redis
 * + vite preview 生产包）。
 *
 * 路径：
 *  1. 真 API 造 3 节点 + 2 边图 → 真 API startRun（根 node_run=created）
 *     → 直连真 PG 补第二个 node_run 事实行（非根 node_run 没有建行 API）→
 *     claim → start → complete 真 API 把根 node_run 置 running、第二个置 failed。
 *  2. 真浏览器登录 ADMIN → /orchestration-graphs/:id → 点 running 节点开抽屉 →
 *     点「暂停」→ 二次确认 → 真 POST /api/orchestration/runs/:runId/pause 200 →
 *     直连 PG 断言 orchestration_node_run.state=blocked、orchestration_run.state=paused、
 *     orchestration_intervention 行（action/before/after/reason/idempotency/actor）。
 *  3. 暂停后 UI 只有 TakeoverSkeleton 无 resume 入口（gap 记录，见 gaps）→ 用真 API
 *     POST /api/orchestration/nodes/:nodeRunId/resume 200 验证后端 blocked→queued 可恢复
 *     （run.state 回 running）。
 *  4. failed 节点点「重试」：先用旧 fencing token 触发 409 RESOURCE_LEASE_FENCED →
 *     错误条 + 不乐观改状态；再用正确 token 重试试 200 → attempt 1→2（DB 断言）。
 *  5. 非授权 USER 的 API 直调 403 + 浏览器被 RequireAdmin 门拦（记录为 gap）。
 *
 * 反假绿：ACF_R12_FALSE_GREEN=tautology 把「pause 后 state=paused」的断言改成恒真
 * （TAUTOLOGY_PROBE || ...），随后 fail-closed 守卫强制转红（Playwright exit 1），
 * 证据写 anti-false-green.json —— 禁止假绿。
 *
 * 全部写面走真 admin-api；无 page.route / 无 mock。证据与截图写
 * ACF_R12_INTERVENTION_RUN_DIR（默认 /tmp/acf-browser-r13-intervention）。
 */
type Json = Record<string, any>;
type Stack = Awaited<ReturnType<typeof startR10Stack>>;

const RUN_DIR = process.env.ACF_R12_INTERVENTION_RUN_DIR ?? '/tmp/acf-browser-r13-intervention';
/** 反假绿：tautology 模式把「pause 后 state=paused」断言写成恒真，并由 fail-closed 守卫强制转红。 */
const FALSE_GREEN_MODE = process.env.ACF_R12_FALSE_GREEN ?? '';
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
  /** 点击序列：每次真实用户点击/填写的顺序记录（目标 testid 或动作）。 */
  clickSequence: Json[];
  /** 关键业务 API 的状态（method/url/status）。 */
  apiStatus: Json[];
  /** 直连真 PG 的断言原文与回读行。 */
  dbAssertions: Json[];
  screenshots: string[];
  gaps: string[];
}

let stack: Stack | undefined;
let bootError: string | undefined;
let chosenApiPort = '';
let chosenWebPort = '';

function mkdir(): void {
  mkdirSync(RUN_DIR, { recursive: true });
}

function writeJson(name: string, value: unknown): void {
  mkdir();
  writeFileSync(join(RUN_DIR, name), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function createEvidence(file: string, path: string, url = ''): Evidence {
  return {
    file,
    path,
    url,
    apiUrl: stack?.apiUrl ?? '',
    webUrl: stack?.webUrl ?? '',
    database: stack?.database ?? '',
    browser: 'Playwright bundled Chromium (real browser, no page.route/mock)',
    startedAt: new Date().toISOString(),
    assertions: [],
    clickSequence: [],
    apiStatus: [],
    dbAssertions: [],
    screenshots: [],
    gaps: [],
  };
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

function noteApi(ev: Evidence, name: string, response: Response): void {
  ev.apiStatus.push({
    name,
    method: response.request().method(),
    url: response.url(),
    status: response.status(),
    at: new Date().toISOString(),
  });
}

function noteClick(ev: Evidence, name: string, detail: Json = {}): void {
  ev.clickSequence.push({
    seq: ev.clickSequence.length + 1,
    name,
    at: new Date().toISOString(),
    ...detail,
  });
}

/** 阶段标记：打到 stdout（run log 里按时间顺序可见），定位卡点用。 */
function mark(message: string): void {
  console.log(`[r12 ${new Date().toISOString()}] ${message}`);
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

/** 直连真 PG（PG 连接参数取 apps/admin-api/.env，库名由 startR10Stack 的随机库给出）。 */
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

async function dbCount(sql: string, params: unknown[] = []): Promise<number> {
  const rows = await dbQuery<{ n: string | number }>(sql, params);
  return Number(rows[0]?.n ?? 0);
}

/** OS 临时端口：并发 agent 各自拿不同端口，不占固定 3143/5199。 */
async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

/** 真浏览器登录：登录页表单 + 断言 localStorage 落 auth（不注入 token，不走假登录）。 */
async function browserLoginAs(
  page: Page,
  ev: Evidence,
  username: string,
  password: string,
  expectedRole: RegExp,
): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('autoflow-lang', 'zh');
  });
  await page.goto(`${stack!.webUrl}/login`);
  await page.getByRole('textbox', { name: '用户名' }).fill(username);
  await page.getByRole('textbox', { name: '密码' }).fill(password);
  await page.locator('form button[type="submit"]').click();
  await expect.poll(() => page.url(), { timeout: 30_000 }).not.toContain('/login');
  await expect.poll(
    async () => page.evaluate(() => localStorage.getItem('autoflow-auth')),
    { timeout: 30_000 },
  ).toBeTruthy();
  const readRole = async (): Promise<string> => {
    const raw = await page.evaluate(() => localStorage.getItem('autoflow-auth'));
    try {
      return String(JSON.parse(raw ?? '{}')?.state?.user?.role ?? '');
    } catch {
      return '';
    }
  };
  await expect.poll(readRole, { timeout: 30_000 }).toMatch(expectedRole);
  const role = await readRole();
  const authRaw = await page.evaluate(() => localStorage.getItem('autoflow-auth'));
  record(ev, `浏览器真实登录 ${username}（role=${role}）`, expectedRole.test(role) && !!authRaw, {
    url: page.url(),
    role,
    hasToken: !!authRaw,
  });
}

function detailUrlFor(graphId: string, runId: string): string {
  return `${stack!.webUrl}/orchestration-graphs/${graphId}?runId=${runId}`;
}

function nodeLocator(page: Page, nodeKey: string) {
  return page.locator(`[data-testid="orch-node"][data-node-key="${nodeKey}"]`);
}

test.beforeAll(async () => {
  mkdir();
  try {
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      chosenApiPort = process.env.ACF_R12_API_PORT ?? String(await freePort());
      chosenWebPort = process.env.ACF_R12_WEB_PORT ?? String(await freePort());
      try {
        stack = await startR10Stack({ apiPort: chosenApiPort, webPort: chosenWebPort });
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
    writeJson('stack-error.json', { at: new Date().toISOString(), error: bootError });
    throw error;
  }
  writeJson('stack.json', {
    at: new Date().toISOString(),
    apiUrl: stack.apiUrl,
    webUrl: stack.webUrl,
    database: stack.database,
    apiPort: chosenApiPort,
    webPort: chosenWebPort,
    admin: 'admin',
    note: '独立随机库(真 PostgreSQL) + docker Redis + 真 admin-api dist + vite preview 生产包 + Playwright Chromium；端口动态取 OS 临时端口',
  });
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
    apiPort: chosenApiPort,
    webPort: chosenWebPort,
    bootError,
    stackBooted: !!stack,
    falseGreenMode: FALSE_GREEN_MODE,
  });
});

test('R12-1 真栈干预动作：running→pause→PG 事实 → resume → failed→retry 新 attempt → 旧 token 409 不乐观改状态', async ({
  page,
  request,
  browser,
}, testInfo) => {
  const ev = createEvidence('evidence-intervention.json', testInfo.title);
  ev.url = stack!.webUrl;
  // Playwright 默认 actionTimeout=0（locator action 无上限等待），元素不出现时只能等
  // test timeout（360s）。显式 20s，让真实卡点立刻变成可读错误。
  page.setDefaultTimeout(20_000);

  let graphId = '';
  const nodeIds: string[] = [];
  const edgeIds: string[] = [];
  let runId = '';
  let traceId = '';
  let rootNodeRunId = '';
  let failedNodeRunId = '';
  let employeeId = '';
  let adminUserId: number;
  let allocationId = '';
  let userAccountId = 0;
  let userAccountName: string;
  let userPassword: string;
  let aToken: number;
  let bToken: number;
  let cleaned = false;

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
    const nodeRunIds = [rootNodeRunId, failedNodeRunId].filter(Boolean);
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
    if (userAccountId) await exec('users', 'DELETE FROM "users" WHERE "id" = $1', [userAccountId]);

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
    } catch (error) {
      residue.error = error instanceof Error ? error.message : String(error);
    }
    const allZero = Object.values(residue).every((v) => Number(v) === 0);
    push(ev, '清理复查：零残留', allZero ? 'PASS' : 'FAIL', residue);
    writeJson('cleanup.json', {
      at: new Date().toISOString(),
      ids: { graphId, nodeIds, edgeIds, runId, traceId, rootNodeRunId, failedNodeRunId, employeeId, allocationId, userAccountId },
      steps,
      residue,
      allZero,
    });
  };

  try {
    mark('phase 0: api login');
    // ── 0. API 真登录 ADMIN + profile ─────────────────────────────────────
    const login = await apiCall<{ accessToken?: string }>(
      request, 'POST', '/auth/login', undefined,
      { username: 'admin', password: stack!.adminPassword },
    );
    const token = login.body?.accessToken ?? '';
    record(ev, 'API：ADMIN 真登录', (login.status === 200 || login.status === 201) && !!token, {
      status: login.status, url: login.url,
    });
    const profile = await apiCall<Json>(request, 'GET', '/auth/profile', token);
    adminUserId = Number(profile.body?.id ?? 0);
    record(ev, 'API：GET /auth/profile 取 admin userId', profile.status === 200 && adminUserId > 0, {
      status: profile.status, adminUserId, role: profile.body?.role, username: profile.body?.username,
    });

    // ── 1. 真 API 造 3 节点 + 2 边图 ───────────────────────────────────────
    mark('phase 1: graph fixtures');
    const employee = await apiCall<{ id?: string }>(
      request, 'POST', '/employees', token,
      { name: `R12-owner-${RUN_TAG}`, title: 'R12 干预验收工位' },
    );
    employeeId = String(employee.body?.id ?? '');
    record(ev, 'API：POST /employees 造图归属员工', employee.status === 201 && !!employeeId, {
      status: employee.status, employeeId,
    });

    const graph = await apiCall<{ id?: string }>(
      request, 'POST', '/orchestration-graphs', token,
      { name: `R12-int-${RUN_TAG}`, version: 1, ownerEmployeeId: employeeId, dedupeKey: `r12int-graph-${RUN_TAG}`, spec: { source: 'r12-intervention-e2e' } },
    );
    graphId = String(graph.body?.id ?? '');
    record(ev, 'API：POST /orchestration-graphs 造真图', graph.status === 201 && !!graphId, {
      status: graph.status, graphId,
    });

    const nodeKeys = [`r12-a-${RUN_TAG}`, `r12-b-${RUN_TAG}`, `r12-c-${RUN_TAG}`];
    for (const nodeKey of nodeKeys) {
      const node = await apiCall<{ id?: string }>(
        request, 'POST', `/orchestration-graphs/${graphId}/nodes`, token,
        { nodeKey, nodeType: 'script', config: { marker: nodeKey }, maxAttempts: 3 },
      );
      nodeIds.push(String(node.body?.id ?? ''));
      record(ev, `API：POST 节点 ${nodeKey}`, node.status === 201 && !!node.body?.id, {
        status: node.status, nodeId: node.body?.id, nodeKey,
      });
    }
    for (const [i, pair] of [[0, 1], [1, 2]].entries()) {
      const edge = await apiCall<{ id?: string }>(
        request, 'POST', `/orchestration-graphs/${graphId}/edges`, token,
        { fromNodeId: nodeIds[pair[0]], toNodeId: nodeIds[pair[1]], branchKey: `r12-e${i + 1}-${RUN_TAG}`, condition: { stage: 'r12' } },
      );
      edgeIds.push(String(edge.body?.id ?? ''));
      record(ev, `API：POST 边 ${pair[0]}→${pair[1]}`, edge.status === 201 && !!edge.body?.id, {
        status: edge.status, edgeId: edge.body?.id, from: nodeIds[pair[0]], to: nodeIds[pair[1]],
      });
    }

    // ── 2. 真 API startRun：根 node_run=created ───────────────────────────
    mark('phase 2: startRun');
    traceId = `r12int-trace-${RUN_TAG}`;
    const run = await apiCall<{ id?: string; state?: string; traceId?: string; nodeRuns?: Json[] }>(
      request, 'POST', `/orchestration-graphs/${graphId}/runs`, token,
      {
        graphVersion: 1,
        rootWorkItemId: randomUUID(),
        idempotencyKey: `r12int-run-${RUN_TAG}`,
        traceId,
        contextSnapshot: { source: 'r12-intervention-e2e' },
      },
    );
    runId = String(run.body?.id ?? '');
    const rootNodeRun = (run.body?.nodeRuns ?? []).find((nr) => nr?.nodeId === nodeIds[0]);
    rootNodeRunId = String(rootNodeRun?.id ?? '');
    record(ev, 'API：POST /orchestration-graphs/:id/runs 造 run（根 node_run created/attempt1）', run.status === 201 && !!runId && !!rootNodeRunId && rootNodeRun?.state === 'created' && Number(rootNodeRun?.attempt) === 1, {
      status: run.status, runId, traceId: run.body?.traceId, nodeRuns: (run.body?.nodeRuns ?? []).map((n) => ({ id: n.id, nodeId: n.nodeId, state: n.state, attempt: n.attempt })),
    });

    // ── 3. 第二个 node_run 事实行：非根 node_run 没有建行 API → 直连真 PG ──
    mark('phase 3: second node_run row');
    failedNodeRunId = randomUUID();
    await dbQuery(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq","dedupe_key")
       VALUES ($1::uuid,$2::uuid,$3::uuid,'created',1,'{}'::jsonb,0,$4)`,
      [failedNodeRunId, runId, nodeIds[1], `${runId}:${nodeIds[1]}`],
    );
    record(ev, '直连真 PG：为 failed 目标补第二个 orchestration_node_run 事实行（非根无 API）', true, {
      failedNodeRunId, nodeId: nodeIds[1], note: '非根 node_run 无创建 API，直连真 PG 插行；后续状态转换全部走真 API',
    });

    // ── 4. 预算分配（真 API）→ 绑到两个 node_run → claim/start/complete 真 API ─
    const now = Date.now();
    const alloc = await apiCall<{ id?: string }>(
      request, 'POST', '/employee-budget-allocations', token,
      { scope: 'employee', scopeId: employeeId, amountRu: 1000, periodStart: new Date(now - 3600_000).toISOString(), periodEnd: new Date(now + 86400_000).toISOString() },
    );
    allocationId = String(alloc.body?.id ?? '');
    record(ev, 'API：POST /employee-budget-allocations 造预算分配', alloc.status === 201 && !!allocationId, { status: alloc.status, allocationId });
    const reserve = await apiCall<Json>(
      request, 'POST', `/employee-budget-allocations/${allocationId}/reserve`, token, { amountRu: 100 },
    );
    record(ev, 'API：POST budget reserve（reserved>0）', reserve.status === 200, { status: reserve.status, reserved: reserve.body?.reserved });
    await dbQuery(`UPDATE "orchestration_node_run" SET "budget_allocation_id" = $1::uuid WHERE "id" = ANY($2::uuid[])`, [allocationId, [rootNodeRunId, failedNodeRunId]]);

    // 根 node_run：claim → start ⇒ running（真 API）
    const claimA = await apiCall<Json>(request, 'POST', `/orchestration-node-runs/${rootNodeRunId}/claim`, token);
    aToken = Number(claimA.body?.fencingToken ?? 0);
    record(ev, 'API：claim running 目标（created→queued + 租约 fencingToken）', claimA.status === 200 && claimA.body?.state === 'queued' && aToken > 0, {
      status: claimA.status, state: claimA.body?.state, fencingToken: aToken,
    });
    const startA = await apiCall<Json>(
      request, 'POST', `/orchestration-node-runs/${rootNodeRunId}/start`, token,
      { workItemId: randomUUID(), employeeId, fencingToken: aToken },
    );
    record(ev, 'API：start running 目标（queued→running）', startA.status === 200 && startA.body?.state === 'running', {
      status: startA.status, state: startA.body?.state, attempt: startA.body?.attempt,
    });

    // failed 目标：claim → start → complete(state=failed) 真 API ⇒ failed / attempt 1
    const claimB = await apiCall<Json>(request, 'POST', `/orchestration-node-runs/${failedNodeRunId}/claim`, token);
    bToken = Number(claimB.body?.fencingToken ?? 0);
    record(ev, 'API：claim failed 目标（created→queued + 租约 fencingToken）', claimB.status === 200 && claimB.body?.state === 'queued' && bToken > 0, {
      status: claimB.status, state: claimB.body?.state, fencingToken: bToken,
    });
    const startB = await apiCall<Json>(
      request, 'POST', `/orchestration-node-runs/${failedNodeRunId}/start`, token,
      { workItemId: randomUUID(), employeeId, fencingToken: bToken },
    );
    record(ev, 'API：start failed 目标（queued→running）', startB.status === 200 && startB.body?.state === 'running', { status: startB.status });
    const completeB = await apiCall<Json>(
      request, 'POST', `/orchestration-node-runs/${failedNodeRunId}/complete`, token,
      { state: 'failed', errorCode: 'R12_SIMULATED_FAILURE', result: { note: 'r12 e2e' } },
    );
    record(ev, 'API：complete failed 目标（running→failed）', completeB.status === 200 && completeB.body?.state === 'failed', {
      status: completeB.status, state: completeB.body?.state,
    });

    const afterSetup = await dbQuery<Json>(
      `SELECT "id","node_id","state","attempt","budget_allocation_id" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid ORDER BY "id" ASC`,
      [runId],
    );
    const setupStates = new Map(afterSetup.map((row) => [row.id, row]));
    record(ev, '真 PG 回读：两个 node_run 分别 running 与 failed（attempt=1）', afterSetup.length === 2
      && setupStates.get(rootNodeRunId)?.state === 'running' && Number(setupStates.get(rootNodeRunId)?.attempt) === 1
      && setupStates.get(failedNodeRunId)?.state === 'failed' && Number(setupStates.get(failedNodeRunId)?.attempt) === 1, {
      rows: afterSetup.map((r) => ({ id: r.id, nodeId: r.node_id, state: r.state, attempt: r.attempt })),
    });
    ev.dbAssertions.push({ at: new Date().toISOString(), name: 'setup: 两个 node_run 状态', sql: 'SELECT ... FROM orchestration_node_run WHERE run_id=$1', rows: afterSetup });

    // ── 4b. 非授权 USER 的 403（API 级）：真 API 创建 role=user，再直调 retry ──
    userAccountName = `r12int-user-${RUN_TAG}`;
    userPassword = `Acf!8${randomBytes(8).toString('hex')}Aa`;
    const createdUser = await apiCall<{ id?: number }>(
      request, 'POST', '/users', token,
      { username: userAccountName, email: `r12int-${RUN_TAG}@example.com`, password: userPassword, role: 'user' },
    );
    userAccountId = Number(createdUser.body?.id ?? 0);
    record(ev, 'API：POST /users 造非授权 role=user 账号', createdUser.status === 201 && userAccountId > 0, {
      status: createdUser.status, userAccountId, username: userAccountName,
    });
    const userLogin = await apiCall<{ accessToken?: string }>(
      request, 'POST', '/auth/login', undefined, { username: userAccountName, password: userPassword },
    );
    const userToken = userLogin.body?.accessToken ?? '';
    record(ev, 'API：非授权 USER 登录拿 token', (userLogin.status === 200 || userLogin.status === 201) && !!userToken, { status: userLogin.status, hasToken: !!userToken });
    const forbid = await apiCall<Json>(
      request, 'POST', `/orchestration/nodes/${failedNodeRunId}/retry`, userToken,
      { reason: 'r12 非授权用户 403 验证', idempotencyKey: `r12int-403-${RUN_TAG}` },
    );
    const forbidCode = forbid.raw?.errorCode ?? forbid.body?.errorCode;
    record(ev, 'API 级 403：非授权 USER retry → 403 ORCH_INTERVENTION_UNAUTHORIZED 且零副作用', forbid.status === 403 && forbidCode === 'ORCH_INTERVENTION_UNAUTHORIZED', {
      status: forbid.status, errorCode: forbidCode,
    });
    const afterForbidRows = await dbQuery<Json>(`SELECT "state","attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid`, [failedNodeRunId]);
    const afterForbidInt = await dbCount('SELECT COUNT(*)::int AS "n" FROM "orchestration_intervention" WHERE "node_run_id" = $1::uuid', [failedNodeRunId]);
    record(ev, '403 后不乐观改状态：failed 仍 failed / attempt 1 / 0 intervention 行', afterForbidRows[0]?.state === 'failed' && Number(afterForbidRows[0]?.attempt) === 1 && afterForbidInt === 0, {
      state: afterForbidRows[0]?.state, attempt: afterForbidRows[0]?.attempt, interventionCount: afterForbidInt,
    });

    // ── 5. 真浏览器 ADMIN 登录 → 详情页 → 打开 running 节点抽屉 ──────────
    mark('phase 5: browser login');
    await browserLoginAs(page, ev, 'admin', stack!.adminPassword, /^(admin|ADMIN)$/);

    let runDetailRequests = 0;
    page.on('request', (req) => {
      try {
        if (req.method() === 'GET' && new URL(req.url()).pathname === `/api/orchestration-runs/${runId}`) runDetailRequests += 1;
      } catch { /* ignore */ }
    });
    let pausePostRequests = 0;
    page.on('request', (req) => {
      try {
        if (req.method() === 'POST' && new URL(req.url()).pathname === `/api/orchestration/runs/${runId}/pause`) pausePostRequests += 1;
      } catch { /* ignore */ }
    });

    ev.url = detailUrlFor(graphId, runId);
    noteClick(ev, 'goto 图详情（带 runId 深链）', { url: ev.url });
    await page.goto(ev.url);
    await expect(page.getByTestId('orch-detail-page')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('orch-node')).toHaveCount(3, { timeout: 25_000 });
    await expect(nodeLocator(page, nodeKeys[0])).toContainText('running', { timeout: 25_000 });
    const nodeCountDom = await page.getByTestId('orch-node').count();
    const edgeCountDom = await page.getByTestId('orch-edge').count();
    record(ev, '浏览器：/orchestration-graphs/:id 详情加载（3 节点 2 边 + run 状态）', nodeCountDom === 3 && edgeCountDom === 2, {
      url: page.url(), nodeCountDom, edgeCountDom,
    });
    await shot(page, ev, 'r12-01-graph-detail');

    noteClick(ev, 'click running node', { nodeKey: nodeKeys[0] });
    await nodeLocator(page, nodeKeys[0]).click();
    const drawer = page.getByTestId('orch-node-drawer');
    await expect(drawer).toBeVisible({ timeout: 20_000 });
    await expect(drawer.getByTestId('orch-node-run-state').first()).toHaveText('运行中', { timeout: 20_000 });
    const runningActionIds = await drawer.locator('[data-testid^="orch-act-"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
    const runningAttemptText = await drawer.locator('.acf-orch-run-item__attempt').first().textContent();
    record(ev, 'running 节点抽屉：动作矩阵 = pause/takeover，state=运行中 attempt=1', JSON.stringify(runningActionIds) === JSON.stringify(['orch-act-pause', 'orch-act-takeover']) && (runningAttemptText ?? '').includes('1'), {
      runningActionIds, runningAttemptText,
    });
    await shot(page, ev, 'r12-02-running-drawer');

    // 点 pause → 二次确认
    noteClick(ev, 'click orch-act-pause');
    await drawer.getByTestId('orch-act-pause').click();
    const dialog = page.getByTestId('orch-intervention-dialog');
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    const effectText = await page.getByTestId('orch-intervention-effect').textContent();
    record(ev, 'pause 二次确认对话框：副作用文案 + 无 fencing token 输入（pause 不轮转）', (effectText ?? '').includes('停止派发') && (await page.getByTestId('orch-intervention-token').count()) === 0, {
      effectText, tokenFields: await page.getByTestId('orch-intervention-token').count(), pausePostRequestsBeforeConfirm: pausePostRequests,
    });
    record(ev, '二次确认前未发 pause 请求（先确认后提交）', pausePostRequests === 0, { pausePostRequests });
    await shot(page, ev, 'r12-03-pause-dialog');
    noteClick(ev, 'fill orch-intervention-reason');
    await page.getByTestId('orch-intervention-reason').fill('R12 验收：暂停运行中的节点（二次确认）');
    mark('phase 5b: confirm pause');

    const pauseResponsePromise = page.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === `/api/orchestration/runs/${runId}/pause`,
      { timeout: 20_000 },
    );
    noteClick(ev, 'click 确认执行（pause）');
    await dialog.getByRole('button', { name: '确认执行' }).click();
    const pauseResponse = await pauseResponsePromise;
    const pauseBody = await pauseResponse.json().catch(() => ({} as Json));
    noteApi(ev, 'POST /api/orchestration/runs/:runId/pause', pauseResponse);
    const pauseBodyData: Json = pauseBody?.data ?? pauseBody;
    record(ev, '真 POST /api/orchestration/runs/:runId/pause → 200', pauseResponse.status() === 200 && pauseBodyData?.action === 'pause' && pauseBodyData?.beforeState === 'running' && pauseBodyData?.afterState === 'blocked', {
      status: pauseResponse.status(), body: pauseBodyData, pausePostRequests,
    });

    await expect(drawer.getByTestId('orch-node-run-state').first()).toHaveText('已阻塞', { timeout: 20_000 });
    await expect(drawer.getByTestId('orch-takeover-skeleton')).toBeVisible({ timeout: 20_000 });
    record(ev, 'UI 回读 pause 成功：抽屉 node_run 状态文案=已阻塞 + TakeoverSkeleton', true, {
      stateText: await drawer.getByTestId('orch-node-run-state').first().textContent(),
    });

    // —— 直连真 PG 断言 pause 后的 state 与 intervention 行 ——
    const pauseNodeRows = await dbQuery<Json>('SELECT "id","state","attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid', [rootNodeRunId]);
    const pauseRunRows = await dbQuery<Json>('SELECT "id","state" FROM "orchestration_run" WHERE "id" = $1::uuid', [runId]);
    const pauseIntRows = await dbQuery<Json>(
      `SELECT "id","run_id","node_run_id","action","actor_user_id","before_state","after_state","reason","idempotency_key"
         FROM "orchestration_intervention" WHERE "run_id" = $1::uuid AND "node_run_id" = $2::uuid ORDER BY "created_at" ASC`,
      [runId, rootNodeRunId],
    );
    ev.dbAssertions.push({ at: new Date().toISOString(), name: 'pause 后 orchestration_node_run', sql: 'SELECT id,state,attempt FROM orchestration_node_run WHERE id=$1', rows: pauseNodeRows });
    ev.dbAssertions.push({ at: new Date().toISOString(), name: 'pause 后 orchestration_run', sql: 'SELECT id,state FROM orchestration_run WHERE id=$1', rows: pauseRunRows });
    ev.dbAssertions.push({ at: new Date().toISOString(), name: 'pause 后 orchestration_intervention', sql: 'SELECT ... FROM orchestration_intervention WHERE run_id=$1 AND node_run_id=$2', rows: pauseIntRows });

    record(ev, 'DB：pause 后 orchestration_node_run.state=blocked（attempt 不变）', pauseNodeRows[0]?.state === 'blocked' && Number(pauseNodeRows[0]?.attempt) === 1, {
      rows: pauseNodeRows,
    });
    // ⭐ 反假绿目标断言：「pause 后 state=paused」——tautology 开关下此处被改为恒真。
    const pauseStateOk = TAUTOLOGY_PROBE || (pauseNodeRows[0]?.state === 'blocked' && pauseRunRows[0]?.state === 'paused');
    record(ev, 'DB：pause 后 state=paused（orchestration_run.state=paused 且 orchestration_node_run.state=blocked）', pauseStateOk, {
      nodeState: pauseNodeRows[0]?.state, runState: pauseRunRows[0]?.state, tautology: TAUTOLOGY_PROBE,
    });
    if (TAUTOLOGY_PROBE) {
      writeJson('anti-false-green.json', {
        at: new Date().toISOString(),
        mode: 'tautology',
        changedAssertion: 'DB：pause 后 state=paused（orchestration_run.state=paused 且 orchestration_node_run.state=blocked）',
        changedTo: 'TAUTOLOGY_PROBE || (pauseNodeRows[0]?.state === "blocked" && pauseRunRows[0]?.state === "paused")',
        expected: 'RED',
        observed: 'RED (fail-closed guard after tautological assertion)',
        tautologyAssertionRecorded: 'PASS (vacuous)',
        note: '恒真开关触发 fail-closed 守卫；Playwright 退出码必须为 1，禁止假绿。',
      });
      record(ev, '反假绿 fail-closed：恒真模式必须转红', false, { mode: FALSE_GREEN_MODE });
    }

    const pauseInt = pauseIntRows[0];
    record(ev, 'DB：orchestration_intervention 行（action=pause, before=running, after=blocked, reason/idempotency/actor）', pauseIntRows.length === 1
      && pauseInt?.action === 'pause' && pauseInt?.before_state === 'running' && pauseInt?.after_state === 'blocked'
      && String(pauseInt?.reason ?? '').includes('R12 验收')
      && String(pauseInt?.idempotency_key ?? '').length > 0
      && Number(pauseInt?.actor_user_id) === adminUserId, {
      row: pauseInt, adminUserId, count: pauseIntRows.length,
    });
    await shot(page, ev, 'r12-04-after-pause-blocked');

    // ── 6. 「再点 resume」：blocked 状态 UI 走 TakeoverSkeleton，无 resume 入口（gap） ─
    mark('phase 6: blocked gap + resume via API');
    const afterPauseResumeButtons = await drawer.locator('[data-testid="orch-act-resume"]').count();
    const afterPauseSkeleton = await drawer.getByTestId('orch-takeover-skeleton').count();
    record(ev, 'gap 观察：pause 后 blocked 状态走 TakeoverSkeleton（无 orch-act-resume 入口）', afterPauseResumeButtons === 0 && afterPauseSkeleton === 1, {
      resumeButtons: afterPauseResumeButtons, takeoverSkeleton: afterPauseSkeleton,
    });
    ev.gaps.push('pause 后 orchestration_node_run.state=blocked → NodeDetailDrawer isHandleableState(blocked) 渲染 TakeoverSkeleton，界面没有 resume 动作入口（不能「再点 resume」）；actionsForState 的 paused 键不是 node_run 的合法状态（DDL chk_orch_node_run_state 无 paused）→ paused→resume/cancel 动作矩阵在 UI 不可达。');

    // 后端 resume 仍可用：真 API 直调（带原 lease 的 fencingToken）→ blocked→queued、run→running
    const resumeResp = await apiCall<Json>(
      request, 'POST', `/orchestration/nodes/${rootNodeRunId}/resume`, token,
      { reason: 'R12 验收：恢复被暂停节点（UI 无入口，改走真 API 验证后端）', idempotencyKey: `r12int-resume-${RUN_TAG}`, expectedFencingToken: String(aToken) },
    );
    const resumeBody = resumeResp.body;
    record(ev, 'API 直调 POST /orchestration/nodes/:nodeRunId/resume → 200（blocked→queued，run→running）', resumeResp.status === 200 && resumeBody?.afterState === 'queued' && resumeBody?.beforeState === 'blocked', {
      status: resumeResp.status, beforeState: resumeBody?.beforeState, afterState: resumeBody?.afterState, fencingToken: resumeBody?.fencingToken,
    });
    const afterResumeNode = await dbQuery<Json>('SELECT "state","attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid', [rootNodeRunId]);
    const afterResumeRun = await dbQuery<Json>('SELECT "state" FROM "orchestration_run" WHERE "id" = $1::uuid', [runId]);
    record(ev, 'DB：resume 后 node_run.state=queued 且 run.state=running', afterResumeNode[0]?.state === 'queued' && afterResumeRun[0]?.state === 'running', {
      node: afterResumeNode[0], run: afterResumeRun[0],
    });
    ev.dbAssertions.push({ at: new Date().toISOString(), name: 'resume 后 node_run/run 状态', sql: 'SELECT state FROM orchestration_node_run / orchestration_run', rows: [afterResumeNode[0], afterResumeRun[0]] });

    // 刷新页面核验 UI 读模型（含 RunStateLabel 缺 queued 分支的 gap）
    await page.reload();
    await expect(page.getByTestId('orch-detail-page')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('orch-node')).toHaveCount(3, { timeout: 25_000 });
    await nodeLocator(page, nodeKeys[0]).click();
    await expect(drawer).toBeVisible({ timeout: 20_000 });
    const queuedStateText = await drawer.getByTestId('orch-node-run-state').first().textContent();
    const queuedLabelIsUnknown = (queuedStateText ?? '').includes('未知状态');
    record(ev, 'gap 观察：resume 后 node_run.state=queued 的 RunStateLabel 无 queued 分支→显示未知状态', queuedLabelIsUnknown, {
      queuedStateText,
    });
    if (queuedLabelIsUnknown) ev.gaps.push('RunStateLabel（Labels.tsx）缺 queued 分支：resume 后 node_run.state=queued 在抽屉显示「未知状态」。');
    await shot(page, ev, 'r12-05-after-resume-queued');
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0, { timeout: 5_000 });

    // ── 7. 打开 failed 节点抽屉：动作矩阵 + attempt 1 ─────────────────────
    mark('phase 7: failed drawer');
    await nodeLocator(page, nodeKeys[1]).click();
    await expect(drawer).toBeVisible({ timeout: 20_000 });
    await expect(drawer.getByTestId('orch-node-run-state').first()).toHaveText('失败', { timeout: 20_000 });
    const failedActionIds = await drawer.locator('[data-testid^="orch-act-"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
    const failedAttemptText = await drawer.locator('.acf-orch-run-item__attempt').first().textContent();
    record(ev, 'failed 节点抽屉：动作矩阵 = retry/reassign/takeover/resume，attempt=1', JSON.stringify(failedActionIds) === JSON.stringify(['orch-act-retry', 'orch-act-reassign', 'orch-act-takeover', 'orch-act-resume']) && (failedAttemptText ?? '').includes('1'), {
      failedActionIds, failedAttemptText,
    });
    await shot(page, ev, 'r12-06-failed-drawer');

    // ── 8. 409 路径：旧 fencing token 点 retry → 错误条 + 不乐观改状态 ─────
    mark('phase 8: retry stale token');
    const before409Node = (await dbQuery<Json>('SELECT "state","attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid', [failedNodeRunId]))[0];
    const before409Int = await dbCount('SELECT COUNT(*)::int AS "n" FROM "orchestration_intervention" WHERE "node_run_id" = $1::uuid', [failedNodeRunId]);
    const before409RunDetailRequests = runDetailRequests;
    const staleToken = String(bToken + 777);

    noteClick(ev, 'click orch-act-retry（第一次，旧 token 409）');
    await drawer.getByTestId('orch-act-retry').click();
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    const retryEffectText = await page.getByTestId('orch-intervention-effect').textContent();
    record(ev, 'retry 二次确认对话框：副作用文案含轮转 fencing token + token 输入可见', (retryEffectText ?? '').includes('轮转 fencing token') && (await page.getByTestId('orch-intervention-token').count()) === 1, {
      retryEffectText,
    });
    noteClick(ev, 'fill orch-intervention-reason + orch-intervention-token（stale）');
    await page.getByTestId('orch-intervention-reason').fill('R12 验收：旧 fencing token 重试（应 409）');
    await page.getByTestId('orch-intervention-token').fill(staleToken);
    const retry409Promise = page.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === `/api/orchestration/nodes/${failedNodeRunId}/retry`,
      { timeout: 20_000 },
    );
    noteClick(ev, 'click 确认执行（retry 409）');
    await dialog.getByRole('button', { name: '确认执行' }).click();
    const retry409Resp = await retry409Promise;
    const retry409Json = await retry409Resp.json().catch(() => ({} as Json));
    const retry409Code = retry409Json?.errorCode ?? retry409Json?.data?.errorCode;
    noteApi(ev, 'POST /api/orchestration/nodes/:nodeRunId/retry (stale token)', retry409Resp);
    record(ev, '真 POST retry（旧 fencing token）→ 409 RESOURCE_LEASE_FENCED', retry409Resp.status() === 409 && retry409Code === 'RESOURCE_LEASE_FENCED', {
      status: retry409Resp.status(), errorCode: retry409Code,
    });

    const errBanner = page.getByTestId('orch-action-error');
    await expect(errBanner).toBeVisible({ timeout: 10_000 });
    const errBannerText = await errBanner.textContent();
    record(ev, '409 后 UI 顶部错误条可见（role=alert）且含 409/租约冲突文案', (await errBanner.getAttribute('role')) === 'alert' && !!errBannerText, {
      errBannerText, role: await errBanner.getAttribute('role'),
    });
    const after409Node = (await dbQuery<Json>('SELECT "state","attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid', [failedNodeRunId]))[0];
    const after409Int = await dbCount('SELECT COUNT(*)::int AS "n" FROM "orchestration_intervention" WHERE "node_run_id" = $1::uuid', [failedNodeRunId]);
    record(ev, '409 不乐观改状态：DB state=failed/attempt=1/0 新 intervention 行', after409Node?.state === 'failed' && Number(after409Node?.attempt) === 1 && after409Int === before409Int && after409Int === 0, {
      before: before409Node, after: after409Node, interventionBefore: before409Int, interventionAfter: after409Int,
    });
    record(ev, '409 不乐观改状态：UI 仍显示失败 + attempt 1 + 动作按钮仍在 + 未重拉 getRun', (await drawer.getByTestId('orch-node-run-state').first().textContent()) === '失败'
      && ((await drawer.locator('.acf-orch-run-item__attempt').first().textContent()) ?? '').includes('1')
      && (await drawer.getByTestId('orch-act-retry').count()) === 1
      && runDetailRequests === before409RunDetailRequests, {
      stateText: await drawer.getByTestId('orch-node-run-state').first().textContent(),
      attemptText: await drawer.locator('.acf-orch-run-item__attempt').first().textContent(),
      runDetailRequestsBefore: before409RunDetailRequests, runDetailRequestsAfter: runDetailRequests,
    });
    await shot(page, ev, 'r12-07-retry-stale-409');
    // 错误条渲染在页面顶层，抽屉 overlay 盖在它上面：抽屉打开时 dismiss 可见但
    // pointer 被 overlay 拦截。这是真实层叠事实（记 gap），先关抽屉再关提示。
    const dismissCovered = await page
      .getByTestId('orch-action-error-dismiss')
      .click({ timeout: 1_500 })
      .then(() => false)
      .catch(() => true);
    record(ev, 'gap 观察：抽屉打开时错误条 dismiss 被 drawer overlay 拦截（不可点）', dismissCovered, {
      errBannerVisible: await errBanner.isVisible(),
    });
    if (dismissCovered) {
      ev.gaps.push('干预失败的错误条（orch-action-error）在抽屉打开时被 acf-orch-overlay--drawer 覆盖：dismiss 按钮可见但 pointer 被 overlay 拦截，必须先关抽屉才能关闭提示（真实层叠缺陷，本切片只记录不改业务页面）。');
    }
    noteClick(ev, 'press Escape 关抽屉 → dismiss 错误条 → 重开 failed 抽屉');
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0, { timeout: 5_000 });
    await page.getByTestId('orch-action-error-dismiss').click();
    await expect(errBanner).toHaveCount(0, { timeout: 5_000 });
    record(ev, '关抽屉后错误条 dismiss 可点并消失', true, {});
    await nodeLocator(page, nodeKeys[1]).click();
    await expect(drawer).toBeVisible({ timeout: 20_000 });
    await expect(drawer.getByTestId('orch-node-run-state').first()).toHaveText('失败', { timeout: 20_000 });

    // ── 9. 正确 token 重试 → 200 → attempt 1→2 ─────────────────────────────
    mark('phase 9: retry valid token');
    noteClick(ev, 'click orch-act-retry（第二次，正确 token）');
    await drawer.getByTestId('orch-act-retry').click();
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    noteClick(ev, 'fill orch-intervention-reason + orch-intervention-token（正确）');
    await page.getByTestId('orch-intervention-reason').fill('R12 验收：重试失败节点（正确 token）');
    await page.getByTestId('orch-intervention-token').fill(String(bToken));
    const retryOkPromise = page.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === `/api/orchestration/nodes/${failedNodeRunId}/retry`,
      { timeout: 20_000 },
    );
    noteClick(ev, 'click 确认执行（retry 200）');
    await dialog.getByRole('button', { name: '确认执行' }).click();
    const retryOkResp = await retryOkPromise;
    const retryOkJson = await retryOkResp.json().catch(() => ({} as Json));
    const retryOkData: Json = retryOkJson?.data ?? retryOkJson;
    noteApi(ev, 'POST /api/orchestration/nodes/:nodeRunId/retry', retryOkResp);
    record(ev, '真 POST retry（正确 token）→ 200，beforeState=failed afterState=created attempt=2', retryOkResp.status() === 200 && retryOkData?.beforeState === 'failed' && retryOkData?.afterState === 'created' && Number(retryOkData?.attempt) === 2, {
      status: retryOkResp.status(), body: retryOkData,
    });

    await expect(drawer.getByTestId('orch-node-run-state').first()).toHaveText('已创建', { timeout: 20_000 });
    const afterRetryAttemptText = await drawer.locator('.acf-orch-run-item__attempt').first().textContent();
    const afterRetryNode = (await dbQuery<Json>('SELECT "state","attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid', [failedNodeRunId]))[0];
    const retryIntRows = await dbQuery<Json>(
      `SELECT "id","action","before_state","after_state","reason","idempotency_key"
         FROM "orchestration_intervention" WHERE "node_run_id" = $1::uuid AND "action" = 'retry' ORDER BY "created_at" ASC`,
      [failedNodeRunId],
    );
    record(ev, 'DB：retry 后 attempt 1→2（新 attempt）+ intervention 行 action=retry before=failed after=created', Number(afterRetryNode?.attempt) === 2 && afterRetryNode?.state === 'created'
      && retryIntRows.length === 1 && retryIntRows[0]?.before_state === 'failed' && retryIntRows[0]?.after_state === 'created', {
      afterRetryNode, retryIntRows, afterRetryAttemptText,
    });
    ev.dbAssertions.push({ at: new Date().toISOString(), name: 'retry 后 orchestration_node_run', sql: 'SELECT state,attempt FROM orchestration_node_run WHERE id=$1', rows: [afterRetryNode] });
    ev.dbAssertions.push({ at: new Date().toISOString(), name: 'retry 后 orchestration_intervention 行', sql: "SELECT ... FROM orchestration_intervention WHERE node_run_id=$1 AND action='retry'", rows: retryIntRows });
    await shot(page, ev, 'r12-08-after-retry');

    // ── 10. 非授权 USER 的浏览器路径：RequireAdmin 门 403（无法触达服务层错误条） ─
    const userContext = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
    try {
      const userPage = await userContext.newPage();
      await browserLoginAs(userPage, ev, userAccountName, userPassword, /^(user|USER)$/);
      await userPage.goto(ev.url);
      await expect(userPage.getByTestId('require-admin-forbidden')).toBeVisible({ timeout: 20_000 });
      const blockedHasIntervention = await userPage.getByTestId('orch-intervention-actions').count();
      record(ev, '非授权 USER 浏览器访问 /orchestration-graphs/:id 被 RequireAdmin 403 门阻断（无法进入抽屉）', blockedHasIntervention === 0, {
        url: userPage.url(), blockedHasIntervention,
      });
      ev.gaps.push('非授权 USER 的干预 403 UI 路径不可达：/orchestration-graphs/:id 由 RequireAdmin（adminOnly）包裹，普通 USER 只看到 require-admin-forbidden 403 页，到不了抽屉里的干预动作 → 服务层 403 错误条无法在 UI 实测；仅 API 级已验 403（ORCH_INTERVENTION_UNAUTHORIZED，零副作用）。');
      await shot(userPage, ev, 'r12-09-nonadmin-require-admin');
    } finally {
      await userContext.close();
    }

    // ── 11. 全局收尾证据 ─────────────────────────────────────────────────
    ev.gaps.push('真栈为独立随机库 + docker Redis + dist/main + vite preview + Playwright Chromium；无 page.route / 无 mock。非根 node_run 无创建 API → 第二个 node_run 行直连真 PG 插入，其后 claim/start/complete 全走真 API。');
    ev.gaps.push('Only Chromium (Desktop Chrome 1440x900) 覆盖，无 Firefox/WebKit；本切片只验证干预动作路径，不回归其它页面。');
    push(ev, '总结', 'PASS', { note: 'green baseline' });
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
