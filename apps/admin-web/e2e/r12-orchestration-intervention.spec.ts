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
import { startR16Stack, waitPost } from './r16-stack.helper';

/**
 * R12 · 第十三批「编排查干预动作真浏览器验收」（L4：真 Chromium + 真 admin-api + 独立真 PG/Redis
 * + vite preview 生产包）。
 *
 * 路径：
 *  1. 真 API 造 3 节点 + 2 边图 → 真 API startRun（根 node_run=created）
 *     → 直连真 PG 补第二个 node_run 事实行（非根 node_run 没有建行 API）→
 *     claim → start → complete 真 API 把根 node_run 置 running、第二个置 failed。
 *  2. 真浏览器登录 ADMIN → /orchestration-graphs/:id → 点 running 节点开抽屉 →
 *     点「暂停」→ 二次确认 → 真 POST /api/orchestration/nodes/:nodeRunId/pause 200 →
 *     直连 PG 断言 orchestration_node_run.state=blocked、orchestration_run.state=paused、
 *     orchestration_intervention 行（action/before/after/reason/idempotency/actor）。
 *  3. 同一抽屉里点「继续」，不填 token → 节点 blocked→queued，run 回 running。
 *  4. failed 节点点「重试」：错误 fencing token 触发 409 RESOURCE_LEASE_FENCED →
 *     确认框内报错并保留输入，原框只改 token，以同一幂等键重提 → attempt 1→2。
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
type Stack = Awaited<ReturnType<typeof startR16Stack>>;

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

/** 直连真 PG（环境变量优先，库名由 startR16Stack 的随机库给出）。 */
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
        stack = await startR16Stack({ apiPort: chosenApiPort, webPort: chosenWebPort, runDir: RUN_DIR });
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

test('R12-1 真栈节点干预：暂停→原节点恢复；失败节点重试 409 保留输入→原框修正 token 同键重提，attempt 1→2', async ({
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
      { runId, reason: 'r12 非授权用户 403 验证', idempotencyKey: `r12int-403-${RUN_TAG}` },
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
    const interventionPosts: string[] = [];
    const confirmedPaths: string[] = [];
    page.on('request', (req) => {
      const { pathname } = new URL(req.url());
      if (req.method() === 'GET' && pathname === `/api/orchestration-runs/${runId}`) runDetailRequests += 1;
      if (req.method() === 'POST' && /^\/api\/orchestration\/(nodes|runs)\//.test(pathname)) interventionPosts.push(pathname);
    });

    ev.url = detailUrlFor(graphId, runId);
    noteClick(ev, 'goto 图详情（带 runId 深链）', { url: ev.url });
    await page.goto(ev.url);
    await expect(page.getByTestId('orch-detail-page')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('orch-node')).toHaveCount(3, { timeout: 25_000 });
    await expect(nodeLocator(page, nodeKeys[0])).toContainText('运行中', { timeout: 25_000 });
    const nodeCountDom = await page.getByTestId('orch-node').count();
    const edgeCountDom = await page.getByTestId('orch-edge').count();
    record(ev, '浏览器：/orchestration-graphs/:id 详情加载（3 节点 2 边 + run 状态）', nodeCountDom === 3 && edgeCountDom === 2, {
      url: page.url(), nodeCountDom, edgeCountDom,
    });
    await shot(page, ev, 'r12-01-graph-detail');

    noteClick(ev, 'click running node', { nodeKey: nodeKeys[0] });
    await nodeLocator(page, nodeKeys[0]).click();
    const drawer = page.getByTestId('orch-node-drawer');
    const dialog = page.getByTestId('orch-intervention-dialog');
    const reasonField = dialog.getByTestId('orch-intervention-reason');
    const tokenField = dialog.getByTestId('orch-intervention-token');
    const confirmButton = dialog.getByRole('button', { name: '确认执行' });
    /**
     * R33 展示态归一：`aggregateNodeRunState` 把 created/queued 统一折叠为
     * 'pending'（Labels 渲染为「待运行」、DAG 节点 `data-state="pending"`）；
     * 抽屉里的 `orch-node-run-state` 仍展示精确 DB 状态（已入队 / 已创建）。
     * 因此第 4/5 参单独钉住 DAG 节点文案与 data-state，避免用精确态误判 DAG 假红，
     * 同时不放松抽屉的精确状态断言。
     */
    const expectNode = async (
      index: number,
      state: string,
      attempt: number,
      dagLabel = state,
      dagState?: string,
    ) => {
      await expect(drawer).toBeVisible();
      await expect(drawer.getByTestId('orch-node-id')).toHaveText(nodeIds[index]);
      await expect(drawer.getByTestId('orch-node-run-state')).toHaveText(state);
      await expect(drawer.locator('.acf-orch-run-item__attempt')).toHaveText(`尝试序号 ${attempt}`);
      const node = nodeLocator(page, nodeKeys[index]);
      await expect(node).toContainText(dagLabel);
      if (dagState) await expect(node).toHaveAttribute('data-state', dagState);
    };
    const confirmNode = async (action: 'pause' | 'resume' | 'retry', nodeRunId: string, reason: string, expectedFencingToken?: string) => {
      // 连续比对完整写序列：确认前不得抢发，确认后不得双发或绕到 run 级路由。
      expect(interventionPosts).toEqual(confirmedPaths);
      const path = `/api/orchestration/nodes/${nodeRunId}/${action}`;
      confirmedPaths.push(path);
      noteClick(ev, `click 确认执行（${action}）`, { nodeRunId });
      const [response] = await Promise.all([waitPost(page, path), confirmButton.click()]);
      noteApi(ev, `POST ${path}`, response);
      expect(interventionPosts).toEqual(confirmedPaths);
      const payload: Json = response.request().postDataJSON();
      expect(payload).toEqual({
        runId, reason, idempotencyKey: expect.stringMatching(/\S/),
        ...(expectedFencingToken === undefined ? {} : { expectedFencingToken }),
      });
      const json: Json = await response.json();
      return { status: response.status(), data: json.data ?? json, payload };
    };
    const readInterventions = () => dbQuery<Json>(
      `SELECT "id","run_id","node_run_id","action","actor_user_id","before_state","after_state","reason","idempotency_key"
         FROM "orchestration_intervention" WHERE "run_id" = $1::uuid ORDER BY "created_at" ASC`, [runId],
    );
    const activeLeases = (nodeRunId: string) => dbQuery<Json>(
      `SELECT "id","fencing_token" FROM "resource_lease" WHERE "resource_key" = $1 AND "expires_at" > now()`, [`node:${nodeRunId}`],
    );

    await expectNode(0, '运行中', 1);
    const runningActionIds = await drawer.locator('[data-testid^="orch-act-"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
    record(ev, 'running 节点抽屉：动作矩阵 = pause/takeover，state=运行中 attempt=1', JSON.stringify(runningActionIds) === JSON.stringify(['orch-act-pause', 'orch-act-takeover']), {
      runningActionIds,
    });
    await shot(page, ev, 'r12-02-running-drawer');

    // 点 pause → 二次确认
    noteClick(ev, 'click orch-act-pause');
    await drawer.getByTestId('orch-act-pause').click();
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    const effectText = await dialog.getByTestId('orch-intervention-effect').textContent();
    record(ev, 'pause 二次确认：仅暂停该节点并释放租约，无 fencing token 输入，确认前未发请求', (effectText ?? '').includes('暂停该节点并释放其租约') && await tokenField.count() === 0 && interventionPosts.length === 0, {
      effectText, interventionPosts: [...interventionPosts],
    });
    await shot(page, ev, 'r12-03-pause-dialog');
    noteClick(ev, 'fill orch-intervention-reason');
    const pauseReason = 'R12 验收：暂停运行中的节点（二次确认）';
    await reasonField.fill(pauseReason);
    mark('phase 5b: confirm pause');

    const pause = await confirmNode('pause', rootNodeRunId, pauseReason);
    record(ev, '真 POST /api/orchestration/nodes/:nodeRunId/pause → 200，仅暂停当前节点', pause.status === 200
      && pause.data.action === 'pause' && pause.data.runId === runId && pause.data.nodeRunId === rootNodeRunId
      && pause.data.beforeState === 'running' && pause.data.afterState === 'blocked' && pause.data.attempt === 1
      && pause.data.pausedNodeRunIds?.length === 1 && pause.data.pausedNodeRunIds[0] === rootNodeRunId, pause);

    await expect(dialog).toHaveCount(0);
    await expectNode(0, '已阻塞', 1);
    await expect(drawer.getByTestId('orch-takeover-skeleton')).toBeVisible();
    await expect(drawer.getByTestId('orch-act-resume')).toBeEnabled();
    await expect(drawer.getByTestId('orch-act-cancel')).toBeEnabled();

    // —— 直连真 PG 断言 pause 后的 state 与 intervention 行 ——
    const pauseNodeRows = await dbQuery<Json>('SELECT "id","state","attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid', [rootNodeRunId]);
    const pauseRunRows = await dbQuery<Json>('SELECT "id","state" FROM "orchestration_run" WHERE "id" = $1::uuid', [runId]);
    const pauseIntRows = await readInterventions();
    const pauseLeases = await activeLeases(rootNodeRunId);
    ev.dbAssertions.push({ at: new Date().toISOString(), name: 'pause 后 orchestration_node_run', sql: 'SELECT id,state,attempt FROM orchestration_node_run WHERE id=$1', rows: pauseNodeRows });
    ev.dbAssertions.push({ at: new Date().toISOString(), name: 'pause 后 orchestration_run', sql: 'SELECT id,state FROM orchestration_run WHERE id=$1', rows: pauseRunRows });
    ev.dbAssertions.push({ at: new Date().toISOString(), name: 'pause 后 orchestration_intervention', sql: 'SELECT ... FROM orchestration_intervention WHERE run_id=$1', rows: pauseIntRows, pauseLeases });

    record(ev, 'DB：pause 后节点 blocked、attempt 不变，租约已释放', pauseNodeRows[0]?.state === 'blocked' && Number(pauseNodeRows[0]?.attempt) === 1 && pauseLeases.length === 0, {
      rows: pauseNodeRows, pauseLeases,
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
      && pauseInt.id === pause.data.id && pauseInt.node_run_id === rootNodeRunId
      && pauseInt.reason === pauseReason && pauseInt.idempotency_key === pause.payload.idempotencyKey
      && Number(pauseInt?.actor_user_id) === adminUserId, {
      row: pauseInt, adminUserId, count: pauseIntRows.length,
    });
    await shot(page, ev, 'r12-04-after-pause-blocked');

    // ── 6. 原节点抽屉中继续，pause 已释放租约，不填旧 token ──
    mark('phase 6: resume in the same drawer');
    noteClick(ev, 'click orch-act-resume（同一抽屉）');
    await drawer.getByTestId('orch-act-resume').click();
    await expect(dialog.getByTestId('orch-intervention-effect')).toContainText('重新排队该节点');
    await expect(tokenField).toHaveValue('');
    const resumeReason = 'R12 验收：恢复被暂停节点';
    noteClick(ev, 'fill orch-intervention-reason（resume，token 留空）');
    await reasonField.fill(resumeReason);
    const resume = await confirmNode('resume', rootNodeRunId, resumeReason);
    record(ev, '真 POST /api/orchestration/nodes/:nodeRunId/resume → 200（同一节点 blocked→queued）', resume.status === 200
      && resume.data.action === 'resume' && resume.data.runId === runId && resume.data.nodeRunId === rootNodeRunId
      && resume.data.beforeState === 'blocked' && resume.data.afterState === 'queued' && resume.data.attempt === 1
      && resume.data.resumedNodeRunIds?.length === 1 && resume.data.resumedNodeRunIds[0] === rootNodeRunId, resume);
    await expect(dialog).toHaveCount(0);
    // R33：DB 是 queued（抽屉「已入队」），DAG 聚合态 pending ⇒「待运行」/ data-state="pending"。
    await expectNode(0, '已入队', 1, '待运行', 'pending');
    const afterResumeNode = await dbQuery<Json>('SELECT "state","attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid', [rootNodeRunId]);
    const afterResumeRun = await dbQuery<Json>('SELECT "state" FROM "orchestration_run" WHERE "id" = $1::uuid', [runId]);
    const resumeIntRows = await readInterventions();
    const resumeInt = resumeIntRows[1];
    const resumeLeases = await activeLeases(rootNodeRunId);
    const resumeFacts = { node: afterResumeNode[0], run: afterResumeRun[0], resumeIntRows, resumeLeases };
    ev.dbAssertions.push({ at: new Date().toISOString(), name: 'resume 后 node_run/run、干预及租约', ...resumeFacts });
    record(ev, 'DB：恢复后 queued / attempt 1、run running，原节点新增一条 resume 和新租约', afterResumeNode[0]?.state === 'queued'
      && Number(afterResumeNode[0].attempt) === 1 && afterResumeRun[0]?.state === 'running'
      && resumeIntRows.length === 2 && resumeIntRows[0].id === pauseInt.id && resumeInt.id === resume.data.id
      && resumeInt.node_run_id === rootNodeRunId && resumeInt.action === 'resume'
      && resumeInt.before_state === 'blocked' && resumeInt.after_state === 'queued' && Number(resumeInt.actor_user_id) === adminUserId
      && resumeInt.reason === resumeReason && resumeInt.idempotency_key === resume.payload.idempotencyKey
      && resumeLeases.length === 1 && Number(resumeLeases[0].fencing_token) > aToken
      && String(resumeLeases[0].fencing_token) === resume.data.fencingToken, resumeFacts);
    await shot(page, ev, 'r12-05-after-resume-queued');
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0, { timeout: 5_000 });

    // ── 7. 打开 failed 节点抽屉：动作矩阵 + attempt 1 ─────────────────────
    mark('phase 7: failed drawer');
    await nodeLocator(page, nodeKeys[1]).click();
    await expectNode(1, '失败', 1);
    const failedActionIds = await drawer.locator('[data-testid^="orch-act-"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
    record(ev, 'failed 节点抽屉：动作矩阵 = retry/reassign/takeover/resume，attempt=1', JSON.stringify(failedActionIds) === JSON.stringify(['orch-act-retry', 'orch-act-reassign', 'orch-act-takeover', 'orch-act-resume']), {
      failedActionIds,
    });
    await shot(page, ev, 'r12-06-failed-drawer');

    // ── 8. 409 路径：不匹配的 fencing token → 原框报错 + 输入和旧读模型不变 ──
    mark('phase 8: retry stale token');
    const before409Node = (await dbQuery<Json>('SELECT "state","attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid', [failedNodeRunId]))[0];
    const before409Leases = await activeLeases(failedNodeRunId);
    record(ev, 'DB：重试前 failed / attempt 1，仍持有最初 claim 的有效租约', before409Node?.state === 'failed'
      && Number(before409Node.attempt) === 1 && before409Leases.length === 1 && Number(before409Leases[0].fencing_token) === bToken,
    { before409Node, before409Leases });
    const before409RunDetailRequests = runDetailRequests;
    const staleToken = String(bToken + 777);
    const retryReason = 'R12 验收：重试失败节点';

    noteClick(ev, 'click orch-act-retry（错误 token 409）');
    await drawer.getByTestId('orch-act-retry').click();
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    await expect(dialog).toHaveRole('dialog');
    await expect(dialog.getByTestId('orch-intervention-effect')).toContainText('轮转 fencing token');
    await expect(tokenField).toBeVisible();
    noteClick(ev, 'fill orch-intervention-reason + orch-intervention-token（stale）');
    await reasonField.fill(retryReason);
    await tokenField.fill(staleToken);
    const originalDialog = await dialog.elementHandle();
    const retry409 = await confirmNode('retry', failedNodeRunId, retryReason, staleToken);
    record(ev, '真 POST retry（错误 fencing token）→ 409 RESOURCE_LEASE_FENCED', retry409.status === 409
      && retry409.data.errorCode === 'RESOURCE_LEASE_FENCED', retry409);

    const inlineError = dialog.getByTestId('orch-intervention-error');
    await expect(inlineError).toHaveRole('alert');
    await expect(inlineError).toBeVisible();
    await expect(inlineError).toContainText('资源租约已失效');
    await expect(inlineError).toBeFocused();
    await expect(page.getByTestId('orch-action-error')).toHaveCount(0);
    await expect(reasonField).toHaveValue(retryReason);
    await expect(tokenField).toHaveValue(staleToken);
    await expect(tokenField).toBeEditable();
    await expect(confirmButton).toBeEnabled();
    record(ev, '409 在原确认框内提示租约冲突并保留理由和 token', await dialog.evaluate((current, original) => current === original, originalDialog), {
      error: await inlineError.textContent(), reason: await reasonField.inputValue(), token: await tokenField.inputValue(),
    });
    const after409Node = (await dbQuery<Json>('SELECT "state","attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid', [failedNodeRunId]))[0];
    const after409Int = await readInterventions();
    const after409Leases = await activeLeases(failedNodeRunId);
    const conflictFacts = { before409Node, after409Node, after409Int, after409Leases };
    ev.dbAssertions.push({ at: new Date().toISOString(), name: '409 后 node_run、干预及租约', ...conflictFacts });
    expect(after409Int).toEqual(resumeIntRows);
    expect(after409Leases).toEqual(before409Leases);
    record(ev, '409 无副作用：DB failed / attempt 1，未写入干预、未轮转租约', after409Node?.state === 'failed'
      && Number(after409Node.attempt) === 1, conflictFacts);
    await expectNode(1, '失败', 1);
    record(ev, '409 不乐观改状态：UI 仍显示失败 + attempt 1 + 动作按钮仍在 + 未重拉 getRun', (await drawer.getByTestId('orch-act-retry').count()) === 1
      && before409RunDetailRequests > 0 && runDetailRequests === before409RunDetailRequests, {
      runDetailRequestsBefore: before409RunDetailRequests, runDetailRequestsAfter: runDetailRequests,
    });
    await shot(page, ev, 'r12-07-retry-stale-409');

    // ── 9. 只就地改 token，不重开、不重填理由；同键重提 → 200 → attempt 1→2 ──
    mark('phase 9: retry valid token');
    noteClick(ev, 'fill orch-intervention-token（原框改正）');
    await tokenField.fill(String(bToken));
    const retryOk = await confirmNode('retry', failedNodeRunId, retryReason, String(bToken));
    record(ev, '真 POST retry（正确 token、同一幂等键）→ 200，failed→created，attempt=2', retryOk.status === 200
      && retryOk.payload.idempotencyKey === retry409.payload.idempotencyKey
      && retryOk.data.runId === runId && retryOk.data.nodeRunId === failedNodeRunId && retryOk.data.action === 'retry'
      && retryOk.data.beforeState === 'failed' && retryOk.data.afterState === 'created' && retryOk.data.attempt === 2, retryOk);

    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('orch-action-error')).toHaveCount(0);
    // R33：retry 后 DB 是 created（抽屉「已创建」、attempt=2），DAG 聚合态 pending ⇒「待运行」。
    await expectNode(1, '已创建', 2, '待运行', 'pending');
    expect(runDetailRequests).toBeGreaterThan(before409RunDetailRequests);
    expect(interventionPosts).toEqual(confirmedPaths);
    const afterRetryNode = (await dbQuery<Json>('SELECT "state","attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid', [failedNodeRunId]))[0];
    const retryIntRows = await readInterventions();
    const retryInt = retryIntRows[2];
    const retryLeases = await activeLeases(failedNodeRunId);
    const retryFacts = { afterRetryNode, retryIntRows, retryLeases };
    ev.dbAssertions.push({ at: new Date().toISOString(), name: 'retry 后 node_run、干预及租约', ...retryFacts });
    expect(retryIntRows.slice(0, 2)).toEqual(resumeIntRows);
    record(ev, 'DB：retry 后 attempt 1→2，仅新增一条同键 retry 干预并轮转租约', Number(afterRetryNode?.attempt) === 2 && afterRetryNode?.state === 'created'
      && retryIntRows.length === 3 && retryInt.id === retryOk.data.id && retryInt.node_run_id === failedNodeRunId && retryInt.action === 'retry'
      && retryInt.before_state === 'failed' && retryInt.after_state === 'created' && Number(retryInt.actor_user_id) === adminUserId
      && retryInt.reason === retryReason && retryInt.idempotency_key === retry409.payload.idempotencyKey
      && retryLeases.length === 1 && Number(retryLeases[0].fencing_token) > bToken
      && String(retryLeases[0].fencing_token) === retryOk.data.fencingToken, retryFacts);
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
