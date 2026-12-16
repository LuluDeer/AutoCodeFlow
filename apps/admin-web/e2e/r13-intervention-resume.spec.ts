/**
 * 真栈浏览器 L4 验收（真 Chromium + 真 admin-api dist + 真 PG/Redis）。
 * CI：admin-web-e2e-authoritative job，`npx playwright test --config=playwright.r13-intervention-resume.config.ts`；
 * 本机手工执行同命令（独立一次性 PG 库 + 自有 api/vite 进程）。
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test';
import { startR16Stack } from './r16-stack.helper';
import {
  type Evidence,
  type Json,
  fail,
  mark,
  mkdir,
  noteApi,
  noteClick,
  push,
  record,
  shot as shotHelper,
  writeJson as writeJsonHelper,
} from './r13-evidence.helper';

/**
 * R13 · 第十四批「干预 pause→resume 真浏览器闭环」（L4：真 Chromium + 真 admin-api dist
 * + 独立真 PG/Redis + vite preview 生产包）。
 *
 * 上一批（R12）验到 pause / retry，但 pause→resume 在 UI 上不可达：动作矩阵把 resume 挂在
 * `paused` 上，而 `paused` 只是 run 的状态（DDL chk_orch_node_run_state 无该值），node_run
 * 永远是 `blocked`。代码已修成 blocked: [resume, cancel]，本切片把这条用户路径
 * 在真浏览器里跑通并留证：
 *
 *  1. 真 API 造 3 节点 2 边图 + startRun（根 node_run=created）。非根 node_run 无建行 API，
 *     B（failed 靶子）与 C（无租约 running 靶子）直连真 PG 插行，其后的状态转换全走真 API。
 *  2. A 走真 API claim→start（running + 排他租约）；C 同时在途（running，无租约）。
 *     浏览器打开 A 抽屉点「暂停」→ 二次确认 → 真 POST /api/orchestration/nodes/:nodeRunId/pause
 *     200 → PG 断言 A=blocked、C 仍 running、run=paused、A 的租约已释放（只暂停抽屉里这个节点）。
 *  3. 同一个抽屉（不关）点「继续」→ 二次确认 → 真 POST /api/orchestration/nodes/:nodeRunId/resume
 *     → PG 断言 node_run=queued、run=running、intervention 两条（pause+resume）；UI 状态标签
 *     必须是「已入队」而不是「未知状态」（R12 gap：RunStateLabel 缺 queued）。
 *     pause 已释放租约，所以 resume 不需要用户知道 fencing token（不填 token 直接 200）。
 *  4. C（无租约 running）走同一条纯点击 pause→resume 闭环（不填 token）。
 *  5. B 点「重试」用旧令牌造 409 → 原确认框保留输入并聚焦错误；实测确认框遮罩高于抽屉、
 *     「返回」按钮中心可命中，点后只关确认框，B 状态、租约与干预记录不变。
 *  6. 收尾用真 API 验证 run 级 pause：暂停全部在途节点并返回 pausedNodeRunIds。
 *
 * 反假绿：ACF_R13_FALSE_GREEN=tautology 把「resume 后 node_run=queued 且 run=running」改成恒真
 * （TAUTOLOGY_PROBE || ...），随后 fail-closed 守卫强制转红（exit 1），证据写 anti-false-green.json。
 *
 * 无 page.route / 无 mock；证据与截图写 ACF_R13_RESUME_RUN_DIR（默认 /tmp/acf-browser-r14-resume）。
 */
type Stack = Awaited<ReturnType<typeof startR16Stack>>;

const RUN_DIR = process.env.ACF_R13_RESUME_RUN_DIR ?? '/tmp/acf-browser-r14-resume';
/** 反假绿：tautology 模式把「resume 后 state=queued」断言写成恒真，并由 fail-closed 守卫强制转红。 */
const FALSE_GREEN_MODE = process.env.ACF_R13_FALSE_GREEN ?? '';
const TAUTOLOGY_PROBE = FALSE_GREEN_MODE === 'tautology';
const RUN_TAG = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

const apiDir = fileURLToPath(new URL('../../admin-api', import.meta.url));
const apiRequire = createRequire(join(apiDir, 'package.json'));
const { Client } = apiRequire('pg');
const databaseEnvPath = join(apiDir, '.env');

let stack: Stack | undefined;
let bootError: string | undefined;
let chosenApiPort = '';
let chosenWebPort = '';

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

/** 只认方法 + 路径的响应等待器；同页面可能并发多次同路径请求，按调用顺序各等一次。 */
function waitPost(page: Page, pathname: string): Promise<Response> {
  return page.waitForResponse(
    (r) => {
      if (r.request().method() !== 'POST') return false;
      try {
        return new URL(r.url()).pathname === pathname;
      } catch {
        return false;
      }
    },
    { timeout: 25_000 },
  );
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
  mkdir(RUN_DIR);
  try {
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      chosenApiPort = process.env.ACF_R13_API_PORT ?? String(await freePort());
      chosenWebPort = process.env.ACF_R13_WEB_PORT ?? String(await freePort());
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
    writeJsonHelper(RUN_DIR, 'stack-error.json', { at: new Date().toISOString(), error: bootError });
    throw error;
  }
});

test.afterAll(async () => {
  try {
    await stack?.cleanup();
  } catch (error) {
    writeJsonHelper(RUN_DIR, 'stack-cleanup-error.json', {
      at: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error),
    });
  }
  writeJsonHelper(RUN_DIR, 'run-summary.json', {
    at: new Date().toISOString(),
    runTag: RUN_TAG,
    apiPort: chosenApiPort,
    webPort: chosenWebPort,
    bootError,
    stackBooted: !!stack,
    falseGreenMode: FALSE_GREEN_MODE,
  });
});

test('R13-1 真浏览器 pause→resume 闭环：跑通 blocked→queued、intervention 两条、409 原框报错且可返回抽屉', async ({
  page,
  request,
}, testInfo) => {
  const ev = createEvidence('evidence-intervention-resume.json', testInfo.title);
  ev.url = stack!.webUrl;
  // Playwright 默认 actionTimeout=0；显式 20s，让真实卡点立刻变成可读错误。
  page.setDefaultTimeout(20_000);

  let employeeId = '';
  let allocationId = '';
  let graphId = '';
  let runId = '';
  let traceId = '';
  const nodeIds: string[] = [];
  const edgeIds: string[] = [];
  const nodeKeys: string[] = [];
  let aNodeRunId = '';
  let bNodeRunId = '';
  let cNodeRunId = '';
  let aToken!: number;
  let bToken!: number;
  let adminUserId!: number;
  let pausePosts = 0;
  let runPausePosts = 0;
  let resumePosts = 0;
  let retryPosts = 0;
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
    const nodeRunIds = [aNodeRunId, bNodeRunId, cNodeRunId].filter(Boolean);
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
      ids: { graphId, nodeIds, edgeIds, runId, traceId, aNodeRunId, bNodeRunId, cNodeRunId, employeeId, allocationId },
      steps,
      residue,
      allZero,
    });
  };

  try {
    // ── 0. API 真登录 ADMIN + profile ──────────────────────────────────────
    mark('phase 0: api login');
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
      status: profile.status, adminUserId, role: profile.body?.role,
    });

    // ── 1. 真 API 造 3 节点 + 2 边图 ───────────────────────────────────────
    mark('phase 1: graph fixtures');
    const employee = await apiCall<{ id?: string }>(
      request, 'POST', '/employees', token,
      { name: `R13-owner-${RUN_TAG}`, title: 'R13 pause→resume 验收工位' },
    );
    employeeId = String(employee.body?.id ?? '');
    record(ev, 'API：POST /employees 造图归属员工', employee.status === 201 && !!employeeId, { status: employee.status, employeeId });

    const graph = await apiCall<{ id?: string }>(
      request, 'POST', '/orchestration-graphs', token,
      {
        name: `R13-resume-${RUN_TAG}`, version: 1, ownerEmployeeId: employeeId,
        dedupeKey: `r13resume-graph-${RUN_TAG}`, spec: { source: 'r13-intervention-resume-e2e' },
      },
    );
    graphId = String(graph.body?.id ?? '');
    record(ev, 'API：POST /orchestration-graphs 造真图', graph.status === 201 && !!graphId, { status: graph.status, graphId });

    // A：带租约的 running 靶子；B：failed 靶子（重试 409）；C：无租约 running 靶子（纯点击 resume）。
    for (const suffix of ['a', 'b', 'c']) {
      const nodeKey = `r13-${suffix}-${RUN_TAG}`;
      nodeKeys.push(nodeKey);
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
        {
          fromNodeId: nodeIds[pair[0]], toNodeId: nodeIds[pair[1]],
          branchKey: `r13-e${i + 1}-${RUN_TAG}`, condition: { stage: 'r13' },
        },
      );
      edgeIds.push(String(edge.body?.id ?? ''));
      record(ev, `API：POST 边 ${pair[0]}→${pair[1]}`, edge.status === 201 && !!edge.body?.id, {
        status: edge.status, edgeId: edge.body?.id,
      });
    }

    // ── 2. 真 API startRun：根 node_run=created ────────────────────────────
    mark('phase 2: startRun');
    traceId = `r13resume-trace-${RUN_TAG}`;
    const run = await apiCall<{ id?: string; state?: string; traceId?: string; nodeRuns?: Json[] }>(
      request, 'POST', `/orchestration-graphs/${graphId}/runs`, token,
      {
        graphVersion: 1,
        rootWorkItemId: randomUUID(),
        idempotencyKey: `r13resume-run-${RUN_TAG}`,
        traceId,
        contextSnapshot: { source: 'r13-intervention-resume-e2e' },
      },
    );
    runId = String(run.body?.id ?? '');
    const rootNodeRun = (run.body?.nodeRuns ?? []).find((nr) => nr?.nodeId === nodeIds[0]);
    aNodeRunId = String(rootNodeRun?.id ?? '');
    record(ev, 'API：POST /orchestration-graphs/:id/runs 造 run（根 node_run created/attempt1）',
      run.status === 201 && !!runId && !!aNodeRunId && rootNodeRun?.state === 'created' && Number(rootNodeRun?.attempt) === 1, {
        status: run.status, runId, traceId: run.body?.traceId,
        nodeRuns: (run.body?.nodeRuns ?? []).map((n) => ({ id: n.id, nodeId: n.nodeId, state: n.state })),
      });

    // ── 3. B/C 的 node_run 事实行：非根 node_run 没有建行 API → 直连真 PG ────
    mark('phase 3: extra node_run rows');
    bNodeRunId = randomUUID();
    await dbQuery(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq","dedupe_key")
       VALUES ($1::uuid,$2::uuid,$3::uuid,'created',1,'{}'::jsonb,0,$4)`,
      [bNodeRunId, runId, nodeIds[1], `${runId}:${nodeIds[1]}`],
    );
    cNodeRunId = randomUUID();
    await dbQuery(
      `INSERT INTO "orchestration_node_run"
         ("id","run_id","node_id","state","attempt","input_snapshot","checkpoint_seq","dedupe_key")
       VALUES ($1::uuid,$2::uuid,$3::uuid,'running',1,'{}'::jsonb,0,$4)`,
      [cNodeRunId, runId, nodeIds[2], `${runId}:${nodeIds[2]}`],
    );
    record(ev, '直连真 PG：补 B(created) 与 C(running，无租约) 两个 node_run 事实行', true, {
      bNodeRunId, cNodeRunId,
      note: '非根 node_run 无创建 API；C 直接置 running 且不建租约，与 A 同时在途，用于验证节点级 pause 不误伤兄弟节点',
    });

    // ── 4. 预算（真 API）→ 绑 A/B → claim/start A；claim/start/complete B ──
    mark('phase 4: budget + state transitions');
    const now = Date.now();
    const alloc = await apiCall<{ id?: string }>(
      request, 'POST', '/employee-budget-allocations', token,
      {
        scope: 'employee', scopeId: employeeId, amountRu: 1000,
        periodStart: new Date(now - 3600_000).toISOString(), periodEnd: new Date(now + 86400_000).toISOString(),
      },
    );
    allocationId = String(alloc.body?.id ?? '');
    record(ev, 'API：POST /employee-budget-allocations 造预算分配', alloc.status === 201 && !!allocationId, {
      status: alloc.status, allocationId,
    });
    const reserve = await apiCall<Json>(request, 'POST', `/employee-budget-allocations/${allocationId}/reserve`, token, { amountRu: 100 });
    record(ev, 'API：POST budget reserve（reserved>0）', reserve.status === 200, { status: reserve.status, reserved: reserve.body?.reserved });
    await dbQuery(
      'UPDATE "orchestration_node_run" SET "budget_allocation_id" = $1::uuid WHERE "id" = ANY($2::uuid[])',
      [allocationId, [aNodeRunId, bNodeRunId]],
    );

    const claimA = await apiCall<Json>(request, 'POST', `/orchestration-node-runs/${aNodeRunId}/claim`, token);
    aToken = Number(claimA.body?.fencingToken ?? 0);
    record(ev, 'API：claim A（created→queued + 租约 fencingToken）', claimA.status === 200 && claimA.body?.state === 'queued' && aToken > 0, {
      status: claimA.status, state: claimA.body?.state, fencingToken: aToken,
    });
    const startA = await apiCall<Json>(
      request, 'POST', `/orchestration-node-runs/${aNodeRunId}/start`, token,
      { workItemId: randomUUID(), employeeId, fencingToken: aToken },
    );
    record(ev, 'API：start A（queued→running，租约 held by A）', startA.status === 200 && startA.body?.state === 'running', {
      status: startA.status, state: startA.body?.state, attempt: startA.body?.attempt,
    });

    const claimB = await apiCall<Json>(request, 'POST', `/orchestration-node-runs/${bNodeRunId}/claim`, token);
    bToken = Number(claimB.body?.fencingToken ?? 0);
    record(ev, 'API：claim B（created→queued + 租约 fencingToken）', claimB.status === 200 && bToken > 0, { status: claimB.status, fencingToken: bToken });
    const startB = await apiCall<Json>(
      request, 'POST', `/orchestration-node-runs/${bNodeRunId}/start`, token,
      { workItemId: randomUUID(), employeeId, fencingToken: bToken },
    );
    record(ev, 'API：start B（queued→running）', startB.status === 200 && startB.body?.state === 'running', { status: startB.status });
    const completeB = await apiCall<Json>(
      request, 'POST', `/orchestration-node-runs/${bNodeRunId}/complete`, token,
      { state: 'failed', errorCode: 'R13_SIMULATED_FAILURE', result: { note: 'r13 e2e' } },
    );
    record(ev, 'API：complete B（running→failed）', completeB.status === 200 && completeB.body?.state === 'failed', {
      status: completeB.status, state: completeB.body?.state,
    });

    const afterSetup = await dbQuery<Json>(
      'SELECT "id","node_id","state","attempt" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid ORDER BY "dedupe_key" ASC',
      [runId],
    );
    const setupById = new Map(afterSetup.map((row) => [row.id, row]));
    const setupLeases = await dbQuery<Json>(
      'SELECT "id","resource_key","fencing_token" FROM "resource_lease" WHERE "resource_key" = ANY($1::text[])',
      [[`node:${aNodeRunId}`, `node:${cNodeRunId}`]],
    );
    record(ev, '真 PG 回读：A=running（持租约）、B=failed、C=running（无租约），A 与 C 同时在途',
      setupById.get(aNodeRunId)?.state === 'running' && setupById.get(bNodeRunId)?.state === 'failed'
        && setupById.get(cNodeRunId)?.state === 'running'
        && setupLeases.some((l) => l.resource_key === `node:${aNodeRunId}`)
        && !setupLeases.some((l) => l.resource_key === `node:${cNodeRunId}`), {
        rows: afterSetup.map((r) => ({ id: r.id, nodeId: r.node_id, state: r.state, attempt: r.attempt })),
        leases: setupLeases,
      });
    ev.dbAssertions.push({ at: new Date().toISOString(), name: 'setup: node_run 状态 + 租约', rows: afterSetup, leases: setupLeases });

    // ── 5. 真浏览器 ADMIN 登录 → 详情页 ────────────────────────────────────
    mark('phase 5: browser login');
    await browserLoginAs(page, ev, 'admin', stack!.adminPassword, /^(admin|ADMIN)$/);
    page.on('request', (req) => {
      if (req.method() !== 'POST') return;
      try {
        const path = new URL(req.url()).pathname;
        if (path.startsWith('/api/orchestration/nodes/') && path.endsWith('/pause')) pausePosts += 1;
        if (path === `/api/orchestration/runs/${runId}/pause`) runPausePosts += 1;
        if (path.startsWith('/api/orchestration/nodes/') && path.endsWith('/resume')) resumePosts += 1;
        if (path.startsWith('/api/orchestration/nodes/') && path.endsWith('/retry')) retryPosts += 1;
      } catch {
        /* ignore */
      }
    });

    ev.url = detailUrlFor(graphId, runId);
    noteClick(ev, 'goto 图详情（带 runId 深链）', { url: ev.url });
    await page.goto(ev.url);
    await expect(page.getByTestId('orch-detail-page')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('orch-node')).toHaveCount(3, { timeout: 25_000 });
    const nodeCountDom = await page.getByTestId('orch-node').count();
    const edgeCountDom = await page.getByTestId('orch-edge').count();
    record(ev, '浏览器：/orchestration-graphs/:id 详情加载（3 节点 2 边）', nodeCountDom === 3 && edgeCountDom === 2, {
      url: page.url(), nodeCountDom, edgeCountDom,
    });

    const drawer = page.getByTestId('orch-node-drawer');
    const dialog = page.getByTestId('orch-intervention-dialog');
    const errBanner = page.getByTestId('orch-action-error');
    const actionIds = async () =>
      await drawer.locator('[data-testid^="orch-act-"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));

    // ── 6. 打开 A（running）抽屉 → 点暂停 → 二次确认 → 真 POST 节点级 pause ─
    mark('phase 6: pause A via UI');
    noteClick(ev, 'click running node A', { nodeKey: nodeKeys[0] });
    await nodeLocator(page, nodeKeys[0]).click();
    await expect(drawer).toBeVisible({ timeout: 20_000 });
    await expect(drawer.getByTestId('orch-node-run-state').first()).toHaveText('运行中', { timeout: 20_000 });
    const runningActionIds = await actionIds();
    record(ev, 'running 节点抽屉：动作矩阵 = pause/takeover（state=运行中）',
      JSON.stringify(runningActionIds) === JSON.stringify(['orch-act-pause', 'orch-act-takeover']), { runningActionIds });
    await shotHelper(RUN_DIR, page, ev, 'r14-01-before-pause-running');

    noteClick(ev, 'click orch-act-pause');
    await drawer.getByTestId('orch-act-pause').click();
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    const pauseEffect = await page.getByTestId('orch-intervention-effect').textContent();
    record(ev, 'pause 二次确认：副作用文案=暂停该节点并释放其租约 + 无 fencing token 输入 + 确认前未发请求',
      (pauseEffect ?? '').includes('暂停该节点') && (pauseEffect ?? '').includes('释放其租约')
        && (await page.getByTestId('orch-intervention-token').count()) === 0
        && pausePosts === 0 && runPausePosts === 0,
      { pauseEffect, pausePosts });
    await shotHelper(RUN_DIR, page, ev, 'r14-02-pause-dialog');
    noteClick(ev, 'fill orch-intervention-reason（pause）');
    await page.getByTestId('orch-intervention-reason').fill('R13 验收：暂停运行中的节点（二次确认）');

    const pauseResponsePromise = waitPost(page, `/api/orchestration/nodes/${aNodeRunId}/pause`);
    noteClick(ev, 'click 确认执行（pause）');
    await dialog.getByRole('button', { name: '确认执行' }).click();
    const pauseResponse = await pauseResponsePromise;
    const pauseJson = await pauseResponse.json().catch(() => ({} as Json));
    const pauseData: Json = pauseJson?.data ?? pauseJson;
    noteApi(ev, 'POST /api/orchestration/nodes/:nodeRunId/pause', pauseResponse);
    const pausedIds: string[] = Array.isArray(pauseData?.pausedNodeRunIds) ? pauseData.pausedNodeRunIds.map(String) : [];
    const releasedLeaseIds: string[] = Array.isArray(pauseData?.releasedLeaseIds) ? pauseData.releasedLeaseIds.map(String) : [];
    record(ev, '真 POST /api/orchestration/nodes/:nodeRunId/pause → 200（before=running after=blocked，仅暂停抽屉里的节点，且未打 run 级端点）',
      pauseResponse.status() === 200 && pauseData?.action === 'pause'
        && pauseData?.beforeState === 'running' && pauseData?.afterState === 'blocked' && pausePosts === 1
        && runPausePosts === 0
        && String(pauseData?.nodeRunId ?? '') === aNodeRunId
        && pausedIds.length === 1 && pausedIds[0] === aNodeRunId
        && releasedLeaseIds.length >= 1, {
        status: pauseResponse.status(), body: pauseData, pausePosts, runPausePosts,
      });

    await expect(drawer.getByTestId('orch-node-run-state').first()).toHaveText('已阻塞', { timeout: 20_000 });
    const blockedActionIds = await actionIds();
    record(ev, 'UI 回读 pause：抽屉显示「已阻塞」且动作矩阵变成 resume/cancel（R13 修复点：不再无入口）',
      JSON.stringify(blockedActionIds) === JSON.stringify(['orch-act-resume', 'orch-act-cancel']), {
        stateText: await drawer.getByTestId('orch-node-run-state').first().textContent(),
        blockedActionIds,
      });

    const pauseNodeRows = await dbQuery<Json>('SELECT "id","state","attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid', [aNodeRunId]);
    const pauseSiblingRows = await dbQuery<Json>('SELECT "id","state","attempt" FROM "orchestration_node_run" WHERE "id" = ANY($1::uuid[])', [[bNodeRunId, cNodeRunId]]);
    const pauseRunRows = await dbQuery<Json>('SELECT "id","state" FROM "orchestration_run" WHERE "id" = $1::uuid', [runId]);
    const pauseLeases = await dbQuery<Json>(
      'SELECT "id","resource_key","fencing_token" FROM "resource_lease" WHERE "resource_key" = ANY($1::text[])',
      [[`node:${aNodeRunId}`, `node:${cNodeRunId}`]],
    );
    const pauseIntRows = await dbQuery<Json>(
      `SELECT "id","action","actor_user_id","before_state","after_state","reason","idempotency_key"
         FROM "orchestration_intervention" WHERE "node_run_id" = $1::uuid ORDER BY "created_at" ASC`,
      [aNodeRunId],
    );
    const pauseSiblingById = new Map(pauseSiblingRows.map((row) => [row.id, row]));
    ev.dbAssertions.push({
      at: new Date().toISOString(),
      name: 'pause 后 node_run/run/intervention/lease',
      rows: [pauseNodeRows[0], ...pauseSiblingRows, pauseRunRows[0]],
      interventions: pauseIntRows, leases: pauseLeases,
    });
    record(ev, 'PG：节点级 pause 后 A=blocked、C 仍 running、B 仍 failed、run=paused、attempt 不变、A 租约已释放',
      pauseNodeRows[0]?.state === 'blocked' && Number(pauseNodeRows[0]?.attempt) === 1
        && pauseSiblingById.get(cNodeRunId)?.state === 'running'
        && pauseSiblingById.get(bNodeRunId)?.state === 'failed'
        && pauseRunRows[0]?.state === 'paused' && pauseIntRows.length === 1
        && pauseIntRows[0]?.action === 'pause' && pauseIntRows[0]?.before_state === 'running'
        && pauseIntRows[0]?.after_state === 'blocked' && Number(pauseIntRows[0]?.actor_user_id) === adminUserId
        && String(pauseIntRows[0]?.reason ?? '').includes('R13 验收')
        && !pauseLeases.some((l) => l.resource_key === `node:${aNodeRunId}`), {
        node: pauseNodeRows[0], siblings: pauseSiblingRows, run: pauseRunRows[0],
        interventions: pauseIntRows, leases: pauseLeases,
      });
    await shotHelper(RUN_DIR, page, ev, 'r14-03-after-pause-blocked');

    // ── 7. 同一个抽屉里点「继续」→ resume → 200 → queued ──────────────────
    mark('phase 7: resume A in the same drawer');
    noteClick(ev, 'click orch-act-resume（同一抽屉，未关闭）');
    await drawer.getByTestId('orch-act-resume').click();
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    const resumeEffect = await page.getByTestId('orch-intervention-effect').textContent();
    record(ev, 'resume 二次确认：副作用文案 + token 输入可见（resume 会轮转 fencing token）',
      (resumeEffect ?? '').includes('重新排队') && (await page.getByTestId('orch-intervention-token').count()) === 1,
      { resumeEffect });
    await shotHelper(RUN_DIR, page, ev, 'r14-04-resume-dialog');

    // pause 已释放 A 的租约（租约不再 active），resume 不需要 fencing token：token 输入留空。
    noteClick(ev, 'fill orch-intervention-reason（resume），token 留空');
    await page.getByTestId('orch-intervention-reason').fill('R13 验收：继续执行被暂停的节点（不填 fencing token）');
    const resumeResponsePromise = waitPost(page, `/api/orchestration/nodes/${aNodeRunId}/resume`);
    noteClick(ev, 'click 确认执行（resume，无 token）');
    await dialog.getByRole('button', { name: '确认执行' }).click();
    const resumeResponse = await resumeResponsePromise;
    const resumeJson = await resumeResponse.json().catch(() => ({} as Json));
    const resumeData: Json = resumeJson?.data ?? resumeJson;
    noteApi(ev, 'POST /api/orchestration/nodes/:nodeRunId/resume', resumeResponse);
    record(ev, '真 POST /api/orchestration/nodes/:nodeRunId/resume（不填 token）→ 200（before=blocked after=queued，pause 释放租约后无需旧 token）',
      resumeResponse.status() === 200 && resumeData?.action === 'resume'
        && resumeData?.beforeState === 'blocked' && resumeData?.afterState === 'queued'
        && resumePosts === 1 && pausePosts === 1, {
        status: resumeResponse.status(), body: resumeData, resumePosts, pausePosts,
      });

    await expect(drawer.getByTestId('orch-node-run-state').first()).toHaveText('已入队', { timeout: 20_000 });
    const queuedStateText = await drawer.getByTestId('orch-node-run-state').first().textContent();
    const queuedActionIds = await actionIds();
    record(ev, 'UI：resume 后状态标签=已入队（不再是「未知状态」）+ 无剩余动作按钮 + 只读提示',
      (queuedStateText ?? '').includes('已入队') && !(queuedStateText ?? '').includes('未知状态')
        && queuedActionIds.length === 0, {
        queuedStateText, queuedActionIds,
      });

    const resumedNodeRows = await dbQuery<Json>('SELECT "id","state","attempt" FROM "orchestration_node_run" WHERE "id" = $1::uuid', [aNodeRunId]);
    const resumedRunRows = await dbQuery<Json>('SELECT "id","state" FROM "orchestration_run" WHERE "id" = $1::uuid', [runId]);
    const resumedSiblingRows = await dbQuery<Json>('SELECT "id","state" FROM "orchestration_node_run" WHERE "id" = $1::uuid', [cNodeRunId]);
    const resumedLeases = await dbQuery<Json>(
      'SELECT "id","resource_key","fencing_token" FROM "resource_lease" WHERE "resource_key" = $1',
      [`node:${aNodeRunId}`],
    );
    const resumedIntRows = await dbQuery<Json>(
      `SELECT "id","action","before_state","after_state","reason","idempotency_key"
         FROM "orchestration_intervention" WHERE "node_run_id" = $1::uuid ORDER BY "created_at" ASC`,
      [aNodeRunId],
    );
    ev.dbAssertions.push({
      at: new Date().toISOString(), name: 'resume 后 node_run/run/intervention/lease',
      rows: [resumedNodeRows[0], ...resumedSiblingRows, resumedRunRows[0]],
      interventions: resumedIntRows, leases: resumedLeases,
    });
    record(ev, 'PG：resume 后 intervention 两条（pause + resume，顺序与 before/after 正确）、C 仍 running、A 重取新租约',
      resumedIntRows.length === 2
        && resumedIntRows[0]?.action === 'pause' && resumedIntRows[1]?.action === 'resume'
        && resumedIntRows[1]?.before_state === 'blocked' && resumedIntRows[1]?.after_state === 'queued'
        && resumedSiblingRows[0]?.state === 'running'
        && resumedLeases.length === 1, {
        interventions: resumedIntRows, siblingC: resumedSiblingRows[0], leases: resumedLeases,
      });

    // ⭐ 反假绿目标断言：「resume 后 node_run=queued 且 run=running」——tautology 开关下恒真。
    const resumeStateOk = TAUTOLOGY_PROBE
      || (resumedNodeRows[0]?.state === 'queued' && resumedRunRows[0]?.state === 'running');
    record(ev, 'DB：resume 后 node_run.state=queued 且 run.state=running', resumeStateOk, {
      nodeState: resumedNodeRows[0]?.state, runState: resumedRunRows[0]?.state, tautology: TAUTOLOGY_PROBE,
    });
    if (TAUTOLOGY_PROBE) {
      writeJsonHelper(RUN_DIR, 'anti-false-green.json', {
        at: new Date().toISOString(),
        mode: 'tautology',
        changedAssertion: 'DB：resume 后 node_run.state=queued 且 run.state=running',
        changedTo: 'TAUTOLOGY_PROBE || (resumedNodeRows[0]?.state === "queued" && resumedRunRows[0]?.state === "running")',
        expected: 'RED',
        observed: 'RED (fail-closed guard after tautological assertion)',
        tautologyAssertionRecorded: 'PASS (vacuous)',
        note: '恒真开关触发 fail-closed 守卫；Playwright 退出码必须为 1，禁止假绿。',
      });
      record(ev, '反假绿 fail-closed：恒真模式必须转红', false, { mode: FALSE_GREEN_MODE });
    }
    await shotHelper(RUN_DIR, page, ev, 'r14-05-after-resume-queued');

    // ── 8. C 节点（无租约 running）：同样走纯点击 pause→resume（不填 token）──
    mark('phase 8: tokenless pause→resume on node C');
    noteClick(ev, 'press Escape 关抽屉（切到 C 节点）');
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0, { timeout: 5_000 });
    noteClick(ev, 'click node C', { nodeKey: nodeKeys[2] });
    await nodeLocator(page, nodeKeys[2]).click();
    await expect(drawer).toBeVisible({ timeout: 20_000 });
    await expect(drawer.getByTestId('orch-node-run-state').first()).toHaveText('运行中', { timeout: 20_000 });
    const cRunningActionIds = await actionIds();
    record(ev, 'C 抽屉（running）动作矩阵 = pause/takeover（A 的 pause 没误伤 C）',
      JSON.stringify(cRunningActionIds) === JSON.stringify(['orch-act-pause', 'orch-act-takeover']), { cRunningActionIds });

    noteClick(ev, 'click orch-act-pause（C）');
    await drawer.getByTestId('orch-act-pause').click();
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    noteClick(ev, 'fill orch-intervention-reason（C pause）');
    await page.getByTestId('orch-intervention-reason').fill('R13 验收：暂停无租约节点 C');
    const cPausePromise = waitPost(page, `/api/orchestration/nodes/${cNodeRunId}/pause`);
    noteClick(ev, 'click 确认执行（C pause）');
    await dialog.getByRole('button', { name: '确认执行' }).click();
    const cPause = await cPausePromise;
    const cPauseJson = await cPause.json().catch(() => ({} as Json));
    const cPauseData: Json = cPauseJson?.data ?? cPauseJson;
    noteApi(ev, 'POST /api/orchestration/nodes/:nodeRunId/pause（C）', cPause);
    await expect(drawer.getByTestId('orch-node-run-state').first()).toHaveText('已阻塞', { timeout: 20_000 });
    record(ev, '真 POST 节点级 pause（C）→ 200（before=running after=blocked，nodeRunId=C）',
      cPause.status() === 200 && cPauseData?.action === 'pause'
        && cPauseData?.beforeState === 'running' && cPauseData?.afterState === 'blocked'
        && String(cPauseData?.nodeRunId ?? '') === cNodeRunId
        && pausePosts === 2 && runPausePosts === 0, {
        status: cPause.status(), body: cPauseData, pausePosts, runPausePosts,
      });
    const cAfterPauseRows = await dbQuery<Json>(
      'SELECT "id","state" FROM "orchestration_node_run" WHERE "id" = ANY($1::uuid[])',
      [[aNodeRunId, cNodeRunId]],
    );
    const cAfterPauseRun = await dbQuery<Json>('SELECT "state" FROM "orchestration_run" WHERE "id" = $1::uuid', [runId]);
    const cAfterPauseById = new Map(cAfterPauseRows.map((r) => [r.id, r]));
    record(ev, 'PG：C 节点级 pause 后 C=blocked、A 仍 queued、run=paused',
      cAfterPauseById.get(cNodeRunId)?.state === 'blocked' && cAfterPauseById.get(aNodeRunId)?.state === 'queued'
        && cAfterPauseRun[0]?.state === 'paused', { rows: cAfterPauseRows, run: cAfterPauseRun[0] });

    noteClick(ev, 'click orch-act-resume（C，不填 token）');
    await drawer.getByTestId('orch-act-resume').click();
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    noteClick(ev, 'fill orch-intervention-reason（C resume），token 留空');
    await page.getByTestId('orch-intervention-reason').fill('R13 验收：恢复无租约节点 C（不填 fencing token）');
    const cResumePromise = waitPost(page, `/api/orchestration/nodes/${cNodeRunId}/resume`);
    noteClick(ev, 'click 确认执行（C resume，无 token）');
    await dialog.getByRole('button', { name: '确认执行' }).click();
    const cResume = await cResumePromise;
    const cResumeJson = await cResume.json().catch(() => ({} as Json));
    const cResumeData: Json = cResumeJson?.data ?? cResumeJson;
    noteApi(ev, 'POST /api/orchestration/nodes/:nodeRunId/resume（C，无 token）', cResume);
    record(ev, '真 POST resume（C，不填 token）→ 200（blocked→queued）：无租约节点的纯点击闭环可达',
      cResume.status() === 200 && cResumeData?.beforeState === 'blocked' && cResumeData?.afterState === 'queued', {
        status: cResume.status(), body: cResumeData,
      });
    await expect(drawer.getByTestId('orch-node-run-state').first()).toHaveText('已入队', { timeout: 20_000 });
    const cNodeRows = await dbQuery<Json>('SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1::uuid', [cNodeRunId]);
    const cRunRows = await dbQuery<Json>('SELECT "state" FROM "orchestration_run" WHERE "id" = $1::uuid', [runId]);
    const cIntRows = await dbQuery<Json>(
      `SELECT "action","before_state","after_state" FROM "orchestration_intervention" WHERE "node_run_id" = $1::uuid ORDER BY "created_at" ASC`,
      [cNodeRunId],
    );
    ev.dbAssertions.push({ at: new Date().toISOString(), name: 'C pause→resume 后 node_run/run/intervention', rows: [cNodeRows[0], cRunRows[0]], interventions: cIntRows });
    record(ev, 'PG：C resume 后 node_run=queued、run=running、intervention 两条（pause+resume）',
      cNodeRows[0]?.state === 'queued' && cRunRows[0]?.state === 'running'
        && cIntRows.length === 2 && cIntRows[0]?.action === 'pause' && cIntRows[1]?.action === 'resume'
        && cIntRows[1]?.before_state === 'blocked' && cIntRows[1]?.after_state === 'queued', {
        node: cNodeRows[0], run: cRunRows[0], interventions: cIntRows,
      });
    await shotHelper(RUN_DIR, page, ev, 'r14-06-c-tokenless-resume-queued');

    // ── 9. B（failed）用旧 token 重试 → 409 留在原确认框，「返回」只关确认框 ──
    mark('phase 9: retry 409 + inline alert + back to the open drawer');
    noteClick(ev, 'press Escape 关抽屉（切到 B 节点）');
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0, { timeout: 5_000 });
    noteClick(ev, 'click node B（failed）', { nodeKey: nodeKeys[1] });
    await nodeLocator(page, nodeKeys[1]).click();
    await expect(drawer).toBeVisible({ timeout: 20_000 });
    await expect(drawer.getByTestId('orch-node-run-state').first()).toHaveText('失败', { timeout: 20_000 });
    const failedActionIds = await actionIds();
    record(ev, 'failed 节点抽屉：动作矩阵 = retry/reassign/takeover/resume',
      JSON.stringify(failedActionIds) === JSON.stringify(['orch-act-retry', 'orch-act-reassign', 'orch-act-takeover', 'orch-act-resume']),
      { failedActionIds });

    const readRetryFacts = () => dbQuery<Json>(
      `SELECT n."state", n."attempt", r."state" AS "runState", l."id" AS "leaseId", l."fencing_token" AS "fencingToken",
              (SELECT COUNT(*)::int FROM "orchestration_intervention" WHERE "node_run_id" = n."id") AS "interventions"
         FROM "orchestration_node_run" n JOIN "orchestration_run" r ON r."id" = n."run_id"
         LEFT JOIN "resource_lease" l ON l."resource_key" = $2 WHERE n."id" = $1::uuid`,
      [bNodeRunId, `node:${bNodeRunId}`],
    );
    const beforeRetry = await readRetryFacts();
    expect(beforeRetry).toMatchObject([{ state: 'failed', attempt: 1, runState: 'running', interventions: 0 }]);
    expect(Number(beforeRetry[0].fencingToken)).toBe(bToken);

    noteClick(ev, 'click orch-act-retry（旧 token）');
    await drawer.getByTestId('orch-act-retry').click();
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    await expect(dialog).toHaveRole('dialog');
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    const originalDialog = await dialog.elementHandle();
    const retryReason = 'R13 验收：旧 fencing token 重试（应 409）';
    const staleToken = String(bToken + 777);
    const reasonField = dialog.getByTestId('orch-intervention-reason');
    const tokenField = dialog.getByTestId('orch-intervention-token');
    noteClick(ev, 'fill orch-intervention-reason + orch-intervention-token（stale）');
    await reasonField.fill(retryReason);
    await tokenField.fill(staleToken);
    noteClick(ev, 'click 确认执行（retry 旧 token）');
    const [retry409] = await Promise.all([
      waitPost(page, `/api/orchestration/nodes/${bNodeRunId}/retry`),
      dialog.getByRole('button', { name: '确认执行' }).click(),
    ]);
    expect(retry409.request().postDataJSON()).toEqual({
      runId, reason: retryReason, expectedFencingToken: staleToken, idempotencyKey: expect.stringMatching(/\S/),
    });
    const retry409Json = await retry409.json().catch(() => ({} as Json));
    const retry409Code = retry409Json?.errorCode ?? retry409Json?.data?.errorCode;
    noteApi(ev, 'POST /api/orchestration/nodes/:nodeRunId/retry（stale token）', retry409);
    record(ev, '真 POST retry（旧 token）→ 409 RESOURCE_LEASE_FENCED',
      retry409.status() === 409 && retry409Code === 'RESOURCE_LEASE_FENCED' && retryPosts === 1, {
        status: retry409.status(), errorCode: retry409Code, retryPosts,
      });

    const inlineError = dialog.getByTestId('orch-intervention-error');
    await expect(inlineError).toBeVisible({ timeout: 10_000 });
    await expect(inlineError).toHaveRole('alert');
    await expect(inlineError).toHaveAttribute('tabindex', '-1');
    await expect(inlineError).toContainText('资源租约已失效');
    await expect(inlineError).toBeFocused();
    await expect(errBanner).toHaveCount(0);
    await expect(drawer).toBeVisible();
    await expect(reasonField).toHaveValue(retryReason);
    await expect(tokenField).toHaveValue(staleToken);
    await expect(reasonField).toBeEditable();
    await expect(tokenField).toBeEditable();
    record(ev, '409 后原确认框保留理由和 token，自动聚焦框内 alert，不显示顶部错误条',
      await dialog.evaluate((current, original) => current === original, originalDialog), {
        role: await inlineError.getAttribute('role'), tabIndex: await inlineError.getAttribute('tabindex'),
        error: await inlineError.textContent(), focused: await inlineError.evaluate((el) => document.activeElement === el),
        reason: await reasonField.inputValue(), token: await tokenField.inputValue(), bannerCount: await errBanner.count(),
      });

    const backButton = dialog.getByRole('button', { name: '返回', exact: true });
    await expect(backButton).toBeVisible();
    const layering = await backButton.evaluate((button) => {
      const overlay = button.closest('.acf-orch-overlay');
      const drawerPanel = document.querySelector('[data-testid="orch-node-drawer"]');
      const scrim = drawerPanel?.closest('.acf-orch-overlay--drawer');
      if (!overlay || !drawerPanel || !scrim) throw new Error('缺少确认框或抽屉遮罩');
      const hitCenter = (el: Element) => {
        const rect = el.getBoundingClientRect();
        return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      };
      const hit = hitCenter(button);
      return {
        dialogZ: getComputedStyle(overlay).zIndex, drawerZ: getComputedStyle(scrim).zIndex,
        coversDrawer: overlay.contains(hitCenter(drawerPanel)),
        hit: { self: button.contains(hit), target: hit?.tagName ?? 'none' },
      };
    });
    record(ev, '回归层叠：确认框遮罩高于并覆盖抽屉，「返回」按钮中心命中自身',
      Number(layering.dialogZ) > Number(layering.drawerZ) && layering.coversDrawer && layering.hit.self, layering);
    const afterRetry = await readRetryFacts();
    expect(afterRetry).toEqual(beforeRetry);
    await shotHelper(RUN_DIR, page, ev, 'r14-07-retry-409-dialog-drawer-open');

    noteClick(ev, 'click 返回（抽屉打开中）');
    await backButton.click({ timeout: 10_000 });
    await expect(dialog).toHaveCount(0, { timeout: 10_000 });
    await expect(errBanner).toHaveCount(0, { timeout: 10_000 });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByTestId('orch-node-id')).toHaveText(nodeIds[1]);
    await expect(drawer.getByTestId('orch-node-run-state')).toHaveText('失败');
    await expect(drawer.locator('.acf-orch-run-item__attempt')).toHaveText('尝试序号 1');
    const afterBack = await readRetryFacts();
    ev.dbAssertions.push({ at: new Date().toISOString(), name: 'B 重试前、409 后和返回后', beforeRetry, afterRetry, afterBack });
    expect(afterBack).toEqual(beforeRetry);
    record(ev, '「返回」只关确认框，未重复提交；B 抽屉仍为失败/尝试序号 1，PG 状态、租约和干预记录未变',
      retryPosts === 1, { retryPosts, drawerVisible: await drawer.isVisible(), beforeRetry, afterRetry, afterBack });
    await shotHelper(RUN_DIR, page, ev, 'r14-08-dialog-closed-drawer-open');

    // ── 10. 真 API 验证 run 级 pause：暂停全部在途节点并返回 pausedNodeRunIds ─
    mark('phase 10: run-level pause (API) pauses all live nodes');
    const runPause = await apiCall<Json>(
      request, 'POST', `/orchestration/runs/${runId}/pause`, token,
      { reason: 'R13 验收：run 级暂停应覆盖全部在途节点', idempotencyKey: `r13resume-runpause-${RUN_TAG}` },
    );
    const runPauseIds: string[] = Array.isArray(runPause.body?.pausedNodeRunIds)
      ? runPause.body.pausedNodeRunIds.map(String).sort() : [];
    const expectedRunPauseIds = [aNodeRunId, cNodeRunId].sort();
    record(ev, 'API：run 级 POST /orchestration/runs/:runId/pause → 200，pausedNodeRunIds 覆盖全部在途节点（A+C，不含终态 B）',
      runPause.status === 200 && JSON.stringify(runPauseIds) === JSON.stringify(expectedRunPauseIds), {
        status: runPause.status, pausedNodeRunIds: runPauseIds, expected: expectedRunPauseIds,
      });
    const afterRunPauseRows = await dbQuery<Json>(
      'SELECT "id","state" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid ORDER BY "id" ASC', [runId],
    );
    const afterRunPauseRun = await dbQuery<Json>('SELECT "state" FROM "orchestration_run" WHERE "id" = $1::uuid', [runId]);
    const afterRunPauseById = new Map(afterRunPauseRows.map((r) => [r.id, r]));
    ev.dbAssertions.push({
      at: new Date().toISOString(), name: 'run 级 pause 后 node_run/run',
      rows: afterRunPauseRows, run: afterRunPauseRun[0],
    });
    record(ev, 'PG：run 级 pause 后 A=blocked、C=blocked、B 仍 failed、run=paused',
      afterRunPauseById.get(aNodeRunId)?.state === 'blocked'
        && afterRunPauseById.get(cNodeRunId)?.state === 'blocked'
        && afterRunPauseById.get(bNodeRunId)?.state === 'failed'
        && afterRunPauseRun[0]?.state === 'paused', {
        rows: afterRunPauseRows, run: afterRunPauseRun[0],
      });

    // ── 11. 收尾：证据 + gaps ─────────────────────────────────────────────
    ev.gaps.push('真栈为独立随机库 + docker Redis + dist/main + vite preview + Playwright Chromium；无 page.route / 无 mock；端口为 OS 临时端口。');
    ev.gaps.push('非根 node_run 无创建 API：B（failed 靶子）与 C（无租约 running 靶子）的 node_run 行直连真 PG 插入；B 的 claim/start/complete、A/C 的 pause/resume、B 的 retry、run 级 pause 全部走真 API + 真浏览器点击。C 的 running 态由插入给定（无真实执行进程、无租约）。');
    ev.gaps.push('R14 已修并在此回归：节点级 pause（POST /orchestration/nodes/:nodeRunId/pause）只把抽屉里这个节点置 blocked，A(running)+C(running) 并存时 A=blocked 且 C 仍 running；pause 释放节点租约，resume 不再要求用户填 fencing token（不填 token 直接 200）；effect 文案=「暂停该节点并释放其租约…」。节点抽屉的 pause 不调用 run 级端点（实测 runPausePosts=0）。run 级 pause 的「全部在途节点 + pausedNodeRunIds」语义由 phase 10 的真 API 断言覆盖。');
    const viewport = page.viewportSize();
    ev.gaps.push(`仅 Chromium（${viewport ? `${viewport.width}x${viewport.height}` : '默认视口'}），无 Firefox/WebKit；本切片只验证 orchestration 干预 pause→resume 与 409 确认框层叠，不回归其它页面。`);
    ev.gaps.push('resume 会把节点放回 queued，但本栈没有 dispatch worker 消费队列：queued 是真实 DB 事实，未验证后续真的被 worker 取回执行。');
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
    writeJsonHelper(RUN_DIR, ev.file, ev);
  }
});
