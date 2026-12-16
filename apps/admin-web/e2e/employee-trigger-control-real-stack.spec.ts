/**
 * 员工定时运行控制 v1 · 真栈浏览器 L4 旅程（R352 切片 D）。
 * Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis；不启动 LLM/执行器。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium。手工执行：
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *   cd apps/admin-api && npm run build          # dist 需含 disable|enable|run-now
 *   export ACF_ADMIN_USERNAME='acf-triggerctl-admin-...'
 *   export ACF_ADMIN_PASSWORD='<一次性临时 ADMIN 口令>'
 *   node artifacts/verification/employee-trigger-control-v1/browser/temp-admin.mjs create
 *   cd apps/admin-web && npx playwright test \
 *     -c scripts/playwright.employee-trigger-control.config.ts
 *   node artifacts/verification/employee-trigger-control-v1/browser/temp-admin.mjs delete
 *
 * ## 旅程（契约 docs/plan/employee-trigger-control-v1.md §2.4）
 *   D1 真 API 前置：能力 → 1 个员工 → 草稿版本（2 条 cron）→ 发布；真 PG 回读
 *      employee_trigger 2 行 enabled=true、next_run_at 非空。
 *   D2 ADMIN 真 UI 登录 → 员工列表按名称搜索 → 员工详情 →「定时运行」面板：
 *      2 条定时计划，目标行「已启用」。
 *   D3 目标行「停用」→ 确认真实 Modal → 行状态「已停用」（data-enabled=false）+
 *      toast「定时计划已停用」；API/真 PG 断言 enabled=false 且 nextRunAt 未被改动；
 *      审计 employee.trigger.disable 1 行；另一行仍「已启用」。
 *   D4 同行「启用」→ 确认 → 状态恢复「已启用」+ toast「定时计划已启用」；
 *      API/真 PG enabled=true、nextRunAt 重算非空；审计 employee.trigger.enable 1 行。
 *   D5 同行「立即运行」→ 确认 → toast「已触发立即运行」；「最近运行」新增 1 行
 *      （title=`<employee.name> · 定时执行`、status=pending、triggerSource=
 *      cron:employee_trigger）；真 PG agent_sessions/agent_thread/审计
 *      employee.trigger.run 均落；nextRunAt/lastRunAt 不变。
 *   双视口 desktop/narrow 各跑一遍；每视口截图 ≤3（合计 ≤6）+ evidence JSON。
 *
 * ## 反假绿（契约 §2.4）
 *   把「停用」按钮改为直连 API 但不刷新 UI：在浏览器响应层替换
 *   EmployeeTriggerPanel 模块（`await load(page)` → `if (kind !== 'disable')
 *   await load(page)`），磁盘 src 零改动。此时停用 API 成功后行仍停留「已启用」，
 *   状态断言必须以「停用后状态应为「已停用」」转红；去掉变异后双视口必须 2 passed。
 *   执行器：artifacts/verification/employee-trigger-control-v1/browser/anti-false-green.mjs。
 *
 * ## 边界
 *   不启动执行器/LLM：run-now 只证明建 employee_run 会话 + agent_thread 锚点 +
 *   队列 job + 审计，不证明真实 worker/LLM 执行；web 侧沿用既有 L4 模板的 Vite
 *   dev server，admin-api 为真实 dist/main。
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect, test, type Page, type Locator, type APIRequestContext,
} from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3119';
// 本机 dev 库 admin 口令与 .env 历史不一致：口令由进程 env 注入，临时 ADMIN 由
// run 脚本（browser/temp-admin.mjs）在库外一次性创建/删除，不写进仓库。
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD
  ?? process.env.E2E_INITIAL_ADMIN_PASSWORD
  ?? 'admin123';
const RUN_TAG = process.env.ACF_TRIGGERCTL_RUN_TAG
  ?? `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
/** 反假绿变异开关：仅浏览器响应层替换模块，磁盘不落任何改动。 */
const MUTANT = process.env.ACF_TRIGGERCTL_MUTANT === 'disable-direct-no-refresh';
const MUTANT_ANCHOR = '停用后状态应为「已停用」';

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(E2E_DIR, '..', '..', '..');
const API_DIR = join(REPO_ROOT, 'apps', 'admin-api');
const SHOT_DIR = join(
  REPO_ROOT, 'artifacts', 'verification', 'employee-trigger-control-v1', 'browser',
);

const CRON_DAILY = '0 9 * * *';
const CRON_EVENING = '30 18 * * *';
const TZ_CN = 'Asia/Shanghai';
const TZ_UTC = 'UTC';
const STATUS_ENABLED = '已启用';
const STATUS_DISABLED = '已停用';
const STATUS_PENDING = '待启动';
const TRIGGER_SOURCE = 'cron:employee_trigger';
const TOAST_DISABLED = '定时计划已停用';
const TOAST_ENABLED = '定时计划已启用';
const TOAST_RAN = '已触发立即运行';
const MODAL_DISABLE_TITLE = '确认停用该定时计划？';
const MODAL_ENABLE_TITLE = '确认启用该定时计划？';
const MODAL_RUN_TITLE = '确认立即运行一次？';

// ── 真 PG 断言（连接参数取根 .env；host 固定 127.0.0.1）──────────────────────
const requireFromApi = createRequire(join(API_DIR, 'package.json'));
interface PgClientLike {
  connect(): Promise<void>;
  query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<void>;
}
const { Client: PgClient } = requireFromApi('pg') as {
  Client: new (cfg: Record<string, unknown>) => PgClientLike;
};
function readEnvValue(file: string, key: string): string | undefined {
  try {
    const line = readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .find((row) => row.startsWith(`${key}=`));
    return line ? line.slice(key.length + 1).trim() : undefined;
  } catch {
    return undefined;
  }
}
const ROOT_ENV = join(REPO_ROOT, '.env');
const DB_CONFIG = {
  host: process.env.ACF_DB_HOST ?? '127.0.0.1',
  port: Number(process.env.ACF_DB_PORT ?? 5432),
  user: process.env.DB_USERNAME ?? readEnvValue(ROOT_ENV, 'DB_USERNAME') ?? 'autoflow',
  password: process.env.DB_PASSWORD ?? readEnvValue(ROOT_ENV, 'DB_PASSWORD') ?? '',
  database: process.env.DB_DATABASE ?? readEnvValue(ROOT_ENV, 'DB_DATABASE') ?? 'autoflow',
};
async function dbQuery<T = Record<string, unknown>>(sql: string, values: unknown[] = []): Promise<T[]> {
  const client = new PgClient(DB_CONFIG);
  await client.connect();
  try {
    return (await client.query(sql, values)).rows as unknown as T[];
  } finally {
    await client.end().catch(() => undefined);
  }
}

// ── 契约类型（后端 DTO 投影）─────────────────────────────────────────────────
interface EmployeeFixture { id: string; name: string; versionId: string }
interface EmployeeTriggerRow {
  id: string; kind: string; cronExpression: string; timezone: string;
  enabled: boolean; nextRunAt: string | Date | null; lastRunAt: string | Date | null;
}
interface EmployeeRunItem {
  sessionId: string; threadId: string; status: string; title: string | null;
  triggerSource: string; createdAt: string; lastActiveAt: string | null;
}
interface EmployeeRunList { data: EmployeeRunItem[]; total: number; page: number; pageSize: number }
interface AuditRow {
  action: string; resource: string | null; resourceId: string | null;
  detail: Record<string, unknown> | null;
}
interface RunNowResponse { status: 'ran' | 'skipped'; sessionId?: string }
interface Evidence {
  startedAt: string; finishedAt?: string; project: string; runTag: string;
  level: 'L4-browser-real-stack'; mutant: boolean; steps: string[];
  apiAssertions: Record<string, unknown>; dbAssertions: Record<string, unknown>;
  fixtures: { mainEmployee: EmployeeFixture; adminUserId: number | null; capabilityKey: string } | null;
  uiAssertions: Record<string, unknown>;
  pageTexts: Record<string, string>;
  gaps: string[]; screenshots: string[]; pageErrors: string[];
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[employee-trigger-control-v1] ${msg}`);
}
function slug(project: string): string {
  return project.includes('narrow') ? 'narrow' : 'desktop';
}
function iso(v: string | Date | null): string | null {
  return v == null ? null : new Date(v).toISOString();
}
async function unwrap<T = unknown>(resp: { json(): Promise<unknown> }): Promise<T> {
  const body = await resp.json().catch(() => ({}));
  return ((body as { data?: unknown })?.data ?? body) as T;
}
async function apiLogin(request: APIRequestContext, username: string, password: string) {
  const resp = await request.post(`${API_BASE}/api/auth/login`, {
    data: { username, password },
  });
  expect([200, 201], `login ${username} status: ${await resp.text().catch(() => '')}`)
    .toContain(resp.status());
  const data = await unwrap<{ accessToken: string; user?: { id: number; role: string } }>(resp);
  expect(data.accessToken, 'login must return accessToken').toBeTruthy();
  return data;
}
async function browserLogin(page: Page, username: string, password: string) {
  await page.goto('/login');
  await page.locator('input[autocomplete="username"]').fill(username);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.locator('form button[type="submit"], button[type="submit"]').click();
  await page.waitForURL(/\/workbench(?:\?|$)/, { timeout: 20_000 });
}
async function shot(page: Page, ev: Evidence, name: string, opts: {
  locator?: Locator; fullPage?: boolean;
} = {}) {
  mkdirSync(SHOT_DIR, { recursive: true });
  const file = join(SHOT_DIR, `${slug(ev.project)}-${name}.png`);
  if (opts.locator) {
    await opts.locator.screenshot({ path: file });
  } else {
    await page.screenshot({ path: file, fullPage: opts.fullPage ?? false });
  }
  ev.screenshots.push(file);
}
function waitApi(page: Page, method: string, urlPart: string, status: number) {
  return page.waitForResponse(
    (r) => r.request().method() === method
      && r.url().includes(urlPart)
      && r.status() === status,
    { timeout: 30_000 },
  );
}
async function expectToast(page: Page, text: string): Promise<string> {
  const notice = page.locator('.ant-message-notice').filter({ hasText: text }).first();
  await expect(notice, `toast「${text}」应出现`).toBeVisible({ timeout: 15_000 });
  return (await notice.innerText()).trim();
}
/** 清掉已收证的 antd message 残影，保证下一张截图只展示本次动作的 toast。 */
async function clearToasts(page: Page) {
  await page.evaluate(() => {
    document.querySelectorAll('.ant-message-notice').forEach((el) => el.remove());
  });
  await page.waitForTimeout(100);
}
/** narrow 视口下把「定时计划」表横向滚到指定列，保证截图能看到状态/操作。 */
async function scrollScheduleTo(page: Page, columnText: string) {
  const content = page.getByTestId('employee-trigger-schedule-table')
    .locator('.ant-table-content').first();
  await content.evaluate((el, text) => {
    const header = Array.from(el.querySelectorAll('th'))
      .find((th) => th.textContent?.includes(text));
    el.scrollLeft = header ? Math.max(0, (header as HTMLElement).offsetLeft - 8) : 0;
  }, columnText);
  await page.waitForTimeout(150);
}

// ── 反假绿：浏览器响应层替换 EmployeeTriggerPanel 模块（磁盘 src 零改动）─────
// 原实现 runAction() 在成功 toast 后 `await load(page)` 并行重拉 triggers+runs。
// 变异后停用分支保留 API 调用与 toast，但跳过刷新 → UI 状态停留「已启用」，
// 状态断言必须转红。只 patch 该模块的响应体，不写任何仓库文件。
async function installDisableNoRefreshMutant(page: Page) {
  await page.route('**/src/pages/employee-detail/EmployeeTriggerPanel.tsx*', async (route) => {
    const response = await route.fetch();
    const original = await response.text();
    const needle = 'await load(page);';
    const occurrences = original.split(needle).length - 1;
    if (occurrences !== 1) {
      throw new Error(`mutant pattern expected exactly 1 occurrence, got ${occurrences}`);
    }
    const body = original.replace(
      needle,
      "if (kind !== 'disable') await load(page);",
    );
    const headers = { ...response.headers() };
    delete headers['content-length'];
    delete headers['content-encoding'];
    delete headers['transfer-encoding'];
    await route.fulfill({ status: response.status(), headers, body });
  });
}

// ── 真 API 前置：能力 + 员工 + 草稿版本（含 triggerConfig）+ 发布 ─────────────
async function createCapability(request: APIRequestContext, token: string, key: string) {
  const resp = await request.post(`${API_BASE}/api/capabilities`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      key, kind: 'skill', label: 'R352 定时运行控制验收能力', visibility: 'global',
      manifest: { name: key, description: 'R352 真栈验收能力' },
    },
  });
  expect(resp.status(), `create capability: ${await resp.text().catch(() => '')}`).toBe(201);
}
async function createEmployee(
  request: APIRequestContext, token: string, name: string, title: string,
): Promise<string> {
  const resp = await request.post(`${API_BASE}/api/employees`, {
    headers: { Authorization: `Bearer ${token}` }, data: { name, title },
  });
  expect(resp.status(), `create employee ${name}: ${await resp.text().catch(() => '')}`).toBe(201);
  return (await unwrap<{ id: string }>(resp)).id;
}
async function createPublishedVersion(
  request: APIRequestContext,
  token: string,
  employeeId: string,
  capabilityKey: string,
  triggerConfig: Array<{ kind: 'cron'; expression: string; timezone: string }>,
  changelog: string,
): Promise<string> {
  const draftResp = await request.post(`${API_BASE}/api/employees/${employeeId}/versions`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      personaPrompt: '[r352] 定时运行控制真栈验收：停用/启用/立即运行。',
      capabilitySet: [capabilityKey],
      triggerConfig,
      changelog,
    },
  });
  expect(draftResp.status(), `create draft ${employeeId}: ${await draftResp.text().catch(() => '')}`)
    .toBe(201);
  const draft = await unwrap<{ id: string }>(draftResp);
  const pubResp = await request.post(
    `${API_BASE}/api/employees/${employeeId}/versions/${draft.id}/publish`,
    { headers: { Authorization: `Bearer ${token}` }, data: { changelog: `${changelog}（发布）` } },
  );
  expect(pubResp.status(), `publish ${employeeId}: ${await pubResp.text().catch(() => '')}`)
    .toBe(201);
  return (await unwrap<{ id: string; status: string }>(pubResp)).id;
}

// ── 员工详情 / 定时运行面板 ──────────────────────────────────────────────────
function scheduleRows(page: Page): Locator {
  return page.getByTestId('employee-trigger-schedule-table')
    .locator('[data-testid^="employee-trigger-row-"]');
}
function runRows(page: Page): Locator {
  return page.getByTestId('employee-trigger-runs-table')
    .locator('[data-testid^="employee-run-row-"]');
}
async function openEmployeeDetailFromList(page: Page, employee: EmployeeFixture) {
  await page.goto('/employees');
  const search = page.getByPlaceholder('搜索名称、岗位');
  await expect(search, '员工列表搜索框应出现').toBeVisible({ timeout: 20_000 });
  await search.fill(employee.name);
  const link = page.getByRole('link', { name: employee.name, exact: true }).first();
  await expect(link, `员工列表应出现 ${employee.name}`).toBeVisible({ timeout: 20_000 });
  const triggerResp = page.waitForResponse(
    (r) => r.url().includes(`/api/employees/${employee.id}/triggers`) && r.status() === 200,
    { timeout: 30_000 },
  );
  const runsResp = page.waitForResponse(
    (r) => r.url().includes(`/api/employees/${employee.id}/runs`) && r.status() === 200,
    { timeout: 30_000 },
  );
  await link.click();
  await page.waitForURL(new RegExp(`/employees/${employee.id}(?:\\?|$)`), { timeout: 20_000 });
  await Promise.all([triggerResp, runsResp]);
  await expect(page.getByTestId('employee-trigger-panel'), '「定时运行」面板应渲染')
    .toBeVisible({ timeout: 20_000 });
}

/** 清理本用例创建的员工：先删线程（employee_version FK RESTRICT），再删会话/员工。 */
async function cleanupEmployees(employeeIds: string[], sessionIds: string[]) {
  if (employeeIds.length === 0) return;
  await dbQuery(`DELETE FROM "agent_thread" WHERE "employee_id" = ANY($1::uuid[])`, [employeeIds]);
  if (sessionIds.length > 0) {
    await dbQuery(`DELETE FROM "agent_sessions" WHERE "id" = ANY($1::uuid[])`, [sessionIds]);
  }
  await dbQuery(`DELETE FROM "employee" WHERE "id" = ANY($1::uuid[])`, [employeeIds]);
}
/** 清掉 run-now 入队的 job（本程不启动 worker，避免遗留 pending job）。 */
async function removeQueueJob(sessionId: string) {
  try {
    const { Queue } = requireFromApi('bullmq') as {
      Queue: new (name: string, opts: Record<string, unknown>) => {
        remove(jobId: string): Promise<unknown>;
        close(): Promise<void>;
      };
    };
    const queue = new Queue('agent-jobs', {
      connection: {
        host: process.env.ACF_REDIS_HOST ?? '127.0.0.1',
        port: Number(process.env.ACF_REDIS_PORT ?? 6379),
      },
    });
    await queue.remove(sessionId);
    await queue.close();
  } catch (err) {
    console.warn(`[employee-trigger-control-v1] queue cleanup failed: ${String(err)}`);
  }
}
/**
 * admin-api 进程同时装着 AgentProcessor（BullMQ worker），run-now 入队的 job
 * 会被同进程立刻消费并把会话推进到 running/终态。本程契约只证明「入队」，
 * 不启动 LLM/执行器 ⇒ 点击前暂停 agent-jobs 队列，让会话保持 pending；
 * 结束时先删 job 再恢复队列。仅测试侧操作，不改产品代码。
 */
async function setAgentQueuePaused(paused: boolean) {
  const { Queue } = requireFromApi('bullmq') as {
    Queue: new (name: string, opts: Record<string, unknown>) => {
      pause(): Promise<void>;
      resume(): Promise<void>;
      close(): Promise<void>;
    };
  };
  const queue = new Queue('agent-jobs', {
    connection: {
      host: process.env.ACF_REDIS_HOST ?? '127.0.0.1',
      port: Number(process.env.ACF_REDIS_PORT ?? 6379),
    },
  });
  try {
    if (paused) await queue.pause();
    else await queue.resume();
  } finally {
    await queue.close();
  }
}

test('员工定时运行控制真栈 L4：停用→启用→立即运行 / 双视口', async (
  { page, request }, testInfo,
) => {
  const ev: Evidence = {
    startedAt: new Date().toISOString(),
    project: testInfo.project.name,
    runTag: `${RUN_TAG}-${slug(testInfo.project.name)}-${Math.random().toString(36).slice(2, 6)}`,
    level: 'L4-browser-real-stack',
    mutant: MUTANT,
    steps: [],
    apiAssertions: {},
    dbAssertions: {},
    fixtures: null,
    uiAssertions: {},
    pageTexts: {},
    gaps: [],
    screenshots: [],
    pageErrors: [],
  };
  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));
  await page.addInitScript(() => {
    localStorage.setItem('autoflow-lang', 'zh');
  });
  if (MUTANT) {
    await installDisableNoRefreshMutant(page);
    log(ev, 'mutant installed: disable branch calls API without load(page) refresh');
  }

  const createdEmployeeIds: string[] = [];
  const createdSessionIds: string[] = [];
  let queuePaused = false;
  try {
    // ── D1 真 API 前置 ───────────────────────────────────────────────────────
    const admin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
    const hdr = { Authorization: `Bearer ${admin.accessToken}` };
    const label = slug(ev.project);
    const capabilityKey = `r352.triggerctl.${label}.${ev.runTag.replace(/[^a-zA-Z0-9]/g, '').slice(-8)}`;
    await createCapability(request, admin.accessToken, capabilityKey);

    const main: EmployeeFixture = {
      id: await createEmployee(request, admin.accessToken,
        `R352-定时控制-${label}-${ev.runTag.slice(-6)}`, '定时运行控制验收员工'),
      name: '',
      versionId: '',
    };
    main.name = `R352-定时控制-${label}-${ev.runTag.slice(-6)}`;
    createdEmployeeIds.push(main.id);
    main.versionId = await createPublishedVersion(
      request, admin.accessToken, main.id, capabilityKey,
      [
        { kind: 'cron', expression: CRON_DAILY, timezone: TZ_CN },
        { kind: 'cron', expression: CRON_EVENING, timezone: TZ_UTC },
      ],
      'R352 定时运行控制真栈验收：2 条定时计划',
    );
    log(ev, `D1 ready: employee=${main.id} (${main.name}), version=${main.versionId}`);

    const triggersDb = await dbQuery<EmployeeTriggerRow>(
      `SELECT "id", "kind", "cron_expression" AS "cronExpression", "timezone",
              "enabled", "next_run_at" AS "nextRunAt", "last_run_at" AS "lastRunAt"
         FROM "employee_trigger" WHERE "employee_id" = $1 ORDER BY "created_at" ASC`,
      [main.id],
    );
    expect(triggersDb.length, '真 PG 员工应有 2 条 employee_trigger').toBe(2);
    const target = triggersDb.find((row) => row.cronExpression === CRON_DAILY);
    const other = triggersDb.find((row) => row.cronExpression === CRON_EVENING);
    expect(target, `应存在 ${CRON_DAILY} 触发器`).toBeTruthy();
    expect(other, `应存在 ${CRON_EVENING} 触发器`).toBeTruthy();
    for (const row of triggersDb) {
      expect(row.enabled, `触发器 ${row.cronExpression} 应 enabled`).toBe(true);
      expect(row.nextRunAt, `触发器 ${row.cronExpression} next_run_at 非空`).not.toBeNull();
    }
    if (!target || !other) {
      throw new Error(
        `trigger fixture missing: ${triggersDb.map((row) => row.cronExpression).join(',')}`,
      );
    }
    const targetId = target.id;
    const otherId = other.id;
    const initialNextRunAt = iso(target.nextRunAt);

    const adminDb = (await dbQuery<{ id: number; role: string; isActive: boolean }>(
      `SELECT "id", "role", "isActive" FROM "users" WHERE "username" = $1`, [ADMIN_USER],
    ))[0];
    expect(adminDb?.role, '临时 ADMIN 角色 admin').toBe('admin');
    expect(adminDb?.isActive, '临时 ADMIN active').toBe(true);
    ev.fixtures = { mainEmployee: main, adminUserId: adminDb?.id ?? null, capabilityKey };

    // ── D2 ADMIN 真 UI：员工列表 → 员工详情 →「定时运行」面板 ────────────────
    await browserLogin(page, ADMIN_USER, ADMIN_PASS);
    await openEmployeeDetailFromList(page, main);
    const panel = page.getByTestId('employee-trigger-panel');
    await expect(panel).toContainText('定时运行');
    await expect(panel).toContainText('定时计划');
    await expect(panel).toContainText('最近运行');
    await expect(scheduleRows(page), '定时计划应有 2 行').toHaveCount(2, { timeout: 20_000 });
    const targetTag = page.getByTestId(`employee-trigger-enabled-${targetId}`);
    await expect(targetTag, `目标行应「${STATUS_ENABLED}」`)
      .toHaveAttribute('data-enabled', 'true', { timeout: 15_000 });
    await expect(targetTag).toContainText(STATUS_ENABLED);
    await expect(page.getByTestId(`employee-trigger-disable-${targetId}`), '停用按钮应可见')
      .toBeVisible();
    await expect(page.getByTestId(`employee-trigger-run-now-${targetId}`), '立即运行按钮应可见')
      .toBeVisible();
    await expect(page.getByTestId(`employee-trigger-enabled-${otherId}`))
      .toHaveAttribute('data-enabled', 'true');
    await expect(runRows(page), '初始最近运行应为 0 行').toHaveCount(0);
    ev.uiAssertions.initial = {
      scheduleRowCount: await scheduleRows(page).count(),
      targetEnabled: await targetTag.getAttribute('data-enabled'),
      runRowCount: await runRows(page).count(),
    };
    ev.pageTexts.initialPanel = (await panel.innerText()).slice(0, 3000);
    log(ev, 'D2 done: 员工详情「定时运行」面板 2 条定时计划可见，目标行「已启用」');

    // ── D3 停用 ─────────────────────────────────────────────────────────────
    {
      const postPromise = waitApi(page, 'POST', `/triggers/${targetId}/disable`, 200);
      const refreshPromise = MUTANT
        ? null
        : waitApi(page, 'GET', `/api/employees/${main.id}/triggers`, 200);
      const toastPromise = expectToast(page, TOAST_DISABLED);
      await page.getByTestId(`employee-trigger-disable-${targetId}`).click();
      const modal = page.locator('.ant-modal-confirm');
      await expect(modal, '停用确认框应出现').toContainText(MODAL_DISABLE_TITLE);
      await expect(page.locator(`#employee-trigger-confirm-ok-${targetId}`), '停用确认按钮应出现')
        .toBeVisible({ timeout: 10_000 });
      await page.locator(`#employee-trigger-confirm-ok-${targetId}`).click();
      const postResp = await postPromise;
      expect(postResp.status()).toBe(200);
      const postBody = await unwrap<EmployeeTriggerRow>(postResp);
      expect(postBody.enabled, 'disable 响应 enabled=false').toBe(false);
      expect(iso(postBody.nextRunAt), '停用不改 nextRunAt（响应）').toBe(initialNextRunAt);
      const toastText = await toastPromise;
      expect(toastText).toContain(TOAST_DISABLED);
      if (refreshPromise) await refreshPromise;
      await expect(targetTag, MUTANT_ANCHOR)
        .toHaveAttribute('data-enabled', 'false', { timeout: 15_000 });
      await expect(targetTag).toContainText(STATUS_DISABLED);
      await expect(page.getByTestId(`employee-trigger-enable-${targetId}`), '启用按钮应出现')
        .toBeVisible();
      await expect(page.getByTestId(`employee-trigger-disable-${targetId}`), '停用按钮应消失')
        .toHaveCount(0);
      await expect(page.getByTestId(`employee-trigger-enabled-${otherId}`), '另一行不受影响')
        .toHaveAttribute('data-enabled', 'true');

      const defaultResp = await request.get(
        `${API_BASE}/api/employees/${main.id}/triggers`, { headers: hdr },
      );
      expect(defaultResp.status(), `API triggers: ${await defaultResp.text().catch(() => '')}`)
        .toBe(200);
      const defaultTriggers = await unwrap<EmployeeTriggerRow[]>(defaultResp);
      const allResp = await request.get(
        `${API_BASE}/api/employees/${main.id}/triggers?includeDisabled=true`, { headers: hdr },
      );
      expect(allResp.status()).toBe(200);
      const allTriggers = await unwrap<EmployeeTriggerRow[]>(allResp);
      const apiTarget = allTriggers.find((row) => row.id === targetId);
      expect(apiTarget?.enabled, 'API includeDisabled=true 目标行 enabled=false').toBe(false);
      expect(iso(apiTarget?.nextRunAt ?? null), 'API 停用后 nextRunAt 未改动')
        .toBe(initialNextRunAt);
      expect(defaultTriggers.map((row) => row.id), '默认 GET 不返回停用行')
        .not.toContain(targetId);

      const dbRow = (await dbQuery<EmployeeTriggerRow>(
        `SELECT "id", "enabled", "next_run_at" AS "nextRunAt", "last_run_at" AS "lastRunAt"
           FROM "employee_trigger" WHERE "id" = $1`, [targetId],
      ))[0];
      expect(dbRow?.enabled, '真 PG 停用后 enabled=false').toBe(false);
      expect(iso(dbRow?.nextRunAt ?? null), '真 PG 停用后 next_run_at 未改动')
        .toBe(initialNextRunAt);
      const auditRows = await dbQuery<AuditRow>(
        `SELECT "action", "resource", "resourceId", "detail"
           FROM "audit_logs"
          WHERE "action" = 'employee.trigger.disable' AND "resourceId" = $1
          ORDER BY "id" ASC`, [main.id],
      );
      expect(auditRows.length, 'audit employee.trigger.disable 应 1 行').toBe(1);
      expect(auditRows[0].resource).toBe('employee');
      expect(auditRows[0].detail).toMatchObject({
        employeeId: main.id, triggerId: targetId, cronExpression: CRON_DAILY,
      });

      ev.apiAssertions.disable = {
        post: postBody, defaultTriggers, allTriggers,
      };
      ev.dbAssertions.disable = { trigger: dbRow, audit: auditRows };
      ev.uiAssertions.disabled = {
        targetEnabled: await targetTag.getAttribute('data-enabled'),
        targetText: (await targetTag.innerText()).trim(),
        enableButtonVisible: await page.getByTestId(`employee-trigger-enable-${targetId}`).isVisible(),
        toast: toastText,
      };
      if (slug(ev.project) === 'narrow') await scrollScheduleTo(page, '启用状态');
      await expect(page.locator('.ant-modal-confirm'), '停用确认框应关闭').toHaveCount(0, {
        timeout: 10_000,
      });
      await clearToasts(page);
      ev.pageTexts.disabledPanel = (await panel.innerText()).slice(0, 3000);
      await shot(page, ev, '1-disabled', { locator: panel });
      log(ev, `D3 done: 停用成功 enabled=false，nextRunAt=${initialNextRunAt}，审计 1 行`);
    }

    // ── D4 启用 ─────────────────────────────────────────────────────────────
    let nextRunAtAfterEnable: string | null = null;
    {
      const postPromise = waitApi(page, 'POST', `/triggers/${targetId}/enable`, 200);
      const refreshPromise = waitApi(page, 'GET', `/api/employees/${main.id}/triggers`, 200);
      const toastPromise = expectToast(page, TOAST_ENABLED);
      await page.getByTestId(`employee-trigger-enable-${targetId}`).click();
      const modal = page.locator('.ant-modal-confirm');
      await expect(modal, '启用确认框应出现').toContainText(MODAL_ENABLE_TITLE);
      await page.locator(`#employee-trigger-confirm-ok-${targetId}`).click();
      const postResp = await postPromise;
      expect(postResp.status()).toBe(200);
      const postBody = await unwrap<EmployeeTriggerRow>(postResp);
      expect(postBody.enabled, 'enable 响应 enabled=true').toBe(true);
      expect(postBody.nextRunAt, 'enable 响应 nextRunAt 重算非空').not.toBeNull();
      const toastText = await toastPromise;
      expect(toastText).toContain(TOAST_ENABLED);
      await refreshPromise;
      await expect(targetTag, '启用后状态应为「已启用」')
        .toHaveAttribute('data-enabled', 'true', { timeout: 15_000 });
      await expect(targetTag).toContainText(STATUS_ENABLED);
      await expect(page.getByTestId(`employee-trigger-disable-${targetId}`), '停用按钮应恢复')
        .toBeVisible();

      const allResp = await request.get(
        `${API_BASE}/api/employees/${main.id}/triggers?includeDisabled=true`, { headers: hdr },
      );
      expect(allResp.status()).toBe(200);
      const allTriggers = await unwrap<EmployeeTriggerRow[]>(allResp);
      const apiTarget = allTriggers.find((row) => row.id === targetId);
      expect(apiTarget?.enabled, 'API 启用后 enabled=true').toBe(true);
      nextRunAtAfterEnable = iso(apiTarget?.nextRunAt ?? null);
      expect(nextRunAtAfterEnable, 'API 启用后 nextRunAt 非空').not.toBeNull();
      if (!nextRunAtAfterEnable) {
        throw new Error('enable returned empty nextRunAt');
      }
      expect(new Date(nextRunAtAfterEnable).getTime(), 'nextRunAt 应在未来 48h 内')
        .toBeGreaterThan(Date.now() - 60_000);

      const dbRow = (await dbQuery<EmployeeTriggerRow>(
        `SELECT "id", "enabled", "next_run_at" AS "nextRunAt", "last_run_at" AS "lastRunAt"
           FROM "employee_trigger" WHERE "id" = $1`, [targetId],
      ))[0];
      expect(dbRow?.enabled, '真 PG 启用后 enabled=true').toBe(true);
      expect(iso(dbRow?.nextRunAt ?? null), '真 PG 启用后 next_run_at=' + nextRunAtAfterEnable)
        .toBe(nextRunAtAfterEnable);
      const auditRows = await dbQuery<AuditRow>(
        `SELECT "action", "resource", "resourceId", "detail"
           FROM "audit_logs"
          WHERE "action" = 'employee.trigger.enable' AND "resourceId" = $1
          ORDER BY "id" ASC`, [main.id],
      );
      expect(auditRows.length, 'audit employee.trigger.enable 应 1 行').toBe(1);
      expect(auditRows[0].detail).toMatchObject({
        employeeId: main.id, triggerId: targetId, cronExpression: CRON_DAILY,
      });

      ev.apiAssertions.enable = { post: postBody, allTriggers };
      ev.dbAssertions.enable = { trigger: dbRow, audit: auditRows };
      ev.uiAssertions.enabled = {
        targetEnabled: await targetTag.getAttribute('data-enabled'),
        targetText: (await targetTag.innerText()).trim(),
        toast: toastText,
      };
      if (slug(ev.project) === 'narrow') await scrollScheduleTo(page, '启用状态');
      await expect(page.locator('.ant-modal-confirm'), '启用确认框应关闭').toHaveCount(0, {
        timeout: 10_000,
      });
      await clearToasts(page);
      ev.pageTexts.enabledPanel = (await panel.innerText()).slice(0, 3000);
      await shot(page, ev, '2-enabled', { locator: panel });
      log(ev, `D4 done: 启用成功 enabled=true，nextRunAt=${nextRunAtAfterEnable}，审计 1 行`);
    }

    // ── D5 立即运行 ─────────────────────────────────────────────────────────
    {
      const beforeRunApiResp = await request.get(
        `${API_BASE}/api/employees/${main.id}/triggers?includeDisabled=true`, { headers: hdr },
      );
      const beforeRun = (await unwrap<EmployeeTriggerRow[]>(beforeRunApiResp))
        .find((row) => row.id === targetId);
      if (!beforeRun) throw new Error('run-now precondition: trigger row missing');
      const nextBeforeRun = iso(beforeRun.nextRunAt);
      expect(iso(beforeRun.lastRunAt), 'run-now 前 lastRunAt 为空').toBeNull();

      const postPromise = waitApi(page, 'POST', `/triggers/${targetId}/run-now`, 201);
      const refreshTriggers = waitApi(page, 'GET', `/api/employees/${main.id}/triggers`, 200);
      const refreshRuns = waitApi(page, 'GET', `/api/employees/${main.id}/runs`, 200);
      const toastPromise = expectToast(page, TOAST_RAN);
      // 先暂停队列再点确认：同进程 AgentProcessor 不得消费本次 job（只验证入队）。
      await setAgentQueuePaused(true);
      queuePaused = true;
      await clearToasts(page);
      await page.getByTestId(`employee-trigger-run-now-${targetId}`).click();
      const modal = page.locator('.ant-modal-confirm');
      await expect(modal, '立即运行确认框应出现').toContainText(MODAL_RUN_TITLE);
      await page.locator(`#employee-trigger-confirm-ok-${targetId}`).click();
      const postResp = await postPromise;
      expect(postResp.status()).toBe(201);
      const runNow = await unwrap<RunNowResponse>(postResp);
      expect(runNow.status, 'run-now 应 ran').toBe('ran');
      const runSessionId = runNow.sessionId;
      expect(runSessionId, 'ran 应返回 sessionId').toBeTruthy();
      if (!runSessionId) throw new Error('run-now returned ran without sessionId');
      createdSessionIds.push(runSessionId);
      const toastText = await toastPromise;
      expect(toastText).toContain(TOAST_RAN);
      await Promise.all([refreshTriggers, refreshRuns]);

      await expect(runRows(page), '最近运行应新增 1 行').toHaveCount(1, { timeout: 20_000 });
      const runRow = page.getByTestId(`employee-run-row-${runSessionId}`);
      await expect(runRow, '新增运行行应可见').toBeVisible({ timeout: 15_000 });
      await expect(runRow).toContainText(`${main.name} · 定时执行`);
      await expect(runRow.locator('[data-status="pending"]')).toContainText(STATUS_PENDING);
      await expect(runRow).toContainText(TRIGGER_SOURCE);
      await expect(page.locator('.ant-modal-confirm'), '立即运行确认框应关闭').toHaveCount(0, {
        timeout: 10_000,
      });
      // 先截图（toast 3s 内自动消失），再做 API/DB 细节断言。
      await runRow.scrollIntoViewIfNeeded();
      await shot(page, ev, '3-run-now', { fullPage: false });

      const runsResp = await request.get(
        `${API_BASE}/api/employees/${main.id}/runs?page=1&pageSize=20`, { headers: hdr },
      );
      expect(runsResp.status()).toBe(200);
      const runsApi = await unwrap<EmployeeRunList>(runsResp);
      expect(runsApi.total, 'API runs total=1').toBe(1);
      expect(runsApi.data[0].sessionId).toBe(runSessionId);
      expect(runsApi.data[0].title).toBe(`${main.name} · 定时执行`);
      expect(runsApi.data[0].status).toBe('pending');
      expect(runsApi.data[0].triggerSource).toBe(TRIGGER_SOURCE);

      const triggersAfterResp = await request.get(
        `${API_BASE}/api/employees/${main.id}/triggers?includeDisabled=true`, { headers: hdr },
      );
      const targetAfter = (await unwrap<EmployeeTriggerRow[]>(triggersAfterResp))
        .find((row) => row.id === targetId);
      if (!targetAfter) throw new Error('run-now: trigger row missing after action');
      expect(iso(targetAfter.nextRunAt), 'run-now 不改 nextRunAt').toBe(nextBeforeRun);
      expect(iso(targetAfter.lastRunAt), 'run-now 不改 lastRunAt').toBeNull();

      const dbSession = (await dbQuery<{
        id: string; kind: string; status: string; title: string; triggerSource: string;
      }>(
        `SELECT "id", "kind", "status", "title", "triggerSource"
           FROM "agent_sessions" WHERE "id" = $1`, [runSessionId],
      ))[0];
      expect(dbSession, '真 PG 应有 employee_run 会话').toBeTruthy();
      expect(dbSession.kind).toBe('employee_run');
      expect(dbSession.status).toBe('pending');
      expect(dbSession.title).toBe(`${main.name} · 定时执行`);
      expect(dbSession.triggerSource).toBe(TRIGGER_SOURCE);
      const dbThread = (await dbQuery<{
        id: string; employeeId: string; sessionId: string;
      }>(
        `SELECT "id", "employee_id" AS "employeeId", "session_id" AS "sessionId"
           FROM "agent_thread" WHERE "session_id" = $1`, [runSessionId],
      ))[0];
      expect(dbThread?.employeeId, '真 PG 应有 agent_thread 锚点').toBe(main.id);
      const dbTrigger = (await dbQuery<EmployeeTriggerRow>(
        `SELECT "id", "enabled", "next_run_at" AS "nextRunAt", "last_run_at" AS "lastRunAt"
           FROM "employee_trigger" WHERE "id" = $1`, [targetId],
      ))[0];
      expect(iso(dbTrigger.nextRunAt), '真 PG run-now 后 next_run_at 不变')
        .toBe(nextRunAtAfterEnable);
      expect(iso(dbTrigger.lastRunAt), '真 PG run-now 后 last_run_at 不变').toBeNull();
      const runAudit = await dbQuery<AuditRow>(
        `SELECT "action", "resource", "resourceId", "detail"
           FROM "audit_logs"
          WHERE "action" = 'employee.trigger.run' AND "resourceId" = $1
          ORDER BY "id" ASC`, [main.id],
      );
      expect(runAudit.length, 'audit employee.trigger.run 应 1 行').toBe(1);
      expect(runAudit[0].detail).toMatchObject({
        employeeId: main.id, triggerId: targetId, status: 'ran',
        sessionId: runSessionId,
      });

      ev.apiAssertions.runNow = {
        post: runNow, runs: runsApi, trigger: targetAfter,
      };
      ev.dbAssertions.runNow = {
        session: dbSession, thread: dbThread, trigger: dbTrigger, audit: runAudit,
      };
      ev.uiAssertions.runNow = {
        runRowCount: await runRows(page).count(),
        runRowText: (await runRow.innerText()).slice(0, 500),
        toast: toastText,
      };
      ev.pageTexts.runNowPanel = (await panel.innerText()).slice(0, 4000);
      log(ev, `D5 done: run-now ran session=${runSessionId}，最近运行 +1 行，审计 1 行`);
    }
  } finally {
    await cleanupEmployees(createdEmployeeIds, createdSessionIds).catch((err) => {
      console.warn(`[employee-trigger-control-v1] cleanup failed: ${String(err)}`);
    });
    for (const sessionId of createdSessionIds) {
      await removeQueueJob(sessionId);
    }
    if (queuePaused) {
      await setAgentQueuePaused(false).catch((err) => {
        console.warn(`[employee-trigger-control-v1] queue resume failed: ${String(err)}`);
      });
    }
  }

  // ── 证据收尾 ─────────────────────────────────────────────────────────────
  ev.gaps.push(
    '本旅程不启动执行器/LLM：run-now 只证明真 API 建 `employee_run` 会话 + '
    + '`agent_thread` 锚点 + 队列 job + `employee.trigger.run` 审计，不证明真实 worker/LLM '
    + '执行或最终运行状态；web 侧沿用既有 L4 模板的 Vite dev server，admin-api 为真实 '
    + 'dist/main；员工/版本/触发器由真 API 前置创建，ADMIN 登录、列表搜索、员工详情、'
    + '停用/启用/立即运行按钮与确认框均为真 UI。',
  );
  ev.pageErrors = pageErrors.map((e) => String(e));
  expect(ev.pageErrors, ev.pageErrors.join('\n')).toEqual([]);
  expect(ev.screenshots.length, '每视口截图 ≤3（双视口合计 ≤6）').toBeLessThanOrEqual(3);
  ev.finishedAt = new Date().toISOString();
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(
    join(SHOT_DIR, `evidence-${slug(testInfo.project.name)}.json`),
    JSON.stringify(ev, null, 2),
  );
});
