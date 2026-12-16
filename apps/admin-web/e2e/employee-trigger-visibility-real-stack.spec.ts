/**
 * 员工定时运行可见性 v1 · 真栈浏览器 L4 旅程（R351 切片 D）。
 * Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis；不启动 LLM/执行器。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium。手工执行：
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *   cd apps/admin-api && npm run build          # dist 需含 GET /api/employees/:id/triggers|runs
 *   export ACF_ADMIN_USERNAME='acf-triggerpanel-admin-...'
 *   export ACF_ADMIN_PASSWORD='<一次性临时 ADMIN 口令>'
 *   node artifacts/verification/employee-trigger-visibility-v1/browser/temp-admin.mjs create
 *   cd apps/admin-web && npx playwright test \
 *     -c scripts/playwright.employee-trigger-visibility.config.ts
 *   node artifacts/verification/employee-trigger-visibility-v1/browser/temp-admin.mjs delete
 *
 * ## 旅程（契约 docs/plan/employee-trigger-visibility-v1.md §2.4）
 *   D1 真 API 前置：能力 → 2 个员工（有触发器 / 无触发器）→ 草稿版本（2 条 cron /
 *      0 条 cron）→ 发布；真 PG 回读 employee_trigger 2 行 enabled=true。
 *   D2 真 PG seed 最近运行：主员工 2 条 employee_run（succeeded / failed）+ 1 条
 *      employee_chat（不应显示）；无触发器员工 1 条 employee_run 作为跨员工诱饵。
 *   D3 ADMIN 真 UI 登录 → 员工列表按名称搜索 → 点击进入员工详情 →「定时运行」面板
 *      显示 2 条定时计划（cron/timezone/启用/下次运行）与最近运行行
 *      （status/title/triggerSource）；截图 1。
 *   D4 无触发器员工详情显示「该员工没有定时计划」空态；截图 2。
 *   双视口 desktop/narrow 各跑一遍；每视口截图 ≤3（合计 ≤6）+ evidence JSON。
 *
 * ## 反假绿（契约 §2.4）
 *   把后端 dist 的 trigger 读面伪造为空（面板空态）→ 断言转红；
 *   把 runs 查询的员工过滤改成恒真（查询全表）→ 跨员工诱饵出现 → 断言转红；
 *   逐字还原 + sha256 一致后复跑双视口必须 2 passed。产物见 browser/anti-false-green.json。
 *
 * ## 边界
 *   不启动执行器/LLM：run 会话按契约 §5 允许 seed，只证明员工详情页「定时运行」
 *   面板可读、空态正确、跨员工/employee_chat 不串；不证明真实 cron 触发或 LLM 执行。
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect, test, type Page, type Locator, type APIRequestContext,
} from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3118';
// 本机 dev 库 admin 口令与 .env 历史不一致：口令由进程 env 注入，临时 ADMIN 由
// run 脚本（browser/temp-admin.mjs）在库外一次性创建/删除，不写进仓库。
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD
  ?? process.env.E2E_INITIAL_ADMIN_PASSWORD
  ?? 'admin123';
const RUN_TAG = process.env.ACF_TRIGGERPANEL_RUN_TAG
  ?? `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(E2E_DIR, '..', '..', '..');
const API_DIR = join(REPO_ROOT, 'apps', 'admin-api');
const SHOT_DIR = join(
  REPO_ROOT, 'artifacts', 'verification', 'employee-trigger-visibility-v1', 'browser',
);

const CRON_DAILY = '0 9 * * *';
const CRON_EVENING = '30 18 * * *';
const TZ_CN = 'Asia/Shanghai';
const TZ_UTC = 'UTC';
const EMPTY_TRIGGER_TEXT = '该员工没有定时计划';
const TRIGGER_SOURCE = 'cron:employee_trigger';
const STATUS_SUCCEEDED = '成功';
const STATUS_FAILED = '失败';

// ── 真 PG 只读断言（连接参数取根 .env；host 固定 127.0.0.1）────────────────────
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
  enabled: boolean; nextRunAt: string | null; lastRunAt: string | null;
}
interface EmployeeRunItem {
  sessionId: string; threadId: string; status: string; title: string | null;
  triggerSource: string; createdAt: string; lastActiveAt: string | null;
}
interface EmployeeRunList { data: EmployeeRunItem[]; total: number; page: number; pageSize: number }
interface SeededRun { sessionId: string; threadId: string; title: string; status: string; kind: string }
interface Evidence {
  startedAt: string; finishedAt?: string; project: string; runTag: string;
  level: 'L4-browser-real-stack'; steps: string[];
  apiAssertions: Record<string, unknown>; dbAssertions: Record<string, unknown>;
  fixtures: {
    mainEmployee: EmployeeFixture; emptyEmployee: EmployeeFixture;
    adminUserId: number | null; capabilityKey: string;
  } | null;
  seededRuns: SeededRun[]; pageTexts: Record<string, string>;
  gaps: string[]; screenshots: string[]; pageErrors: string[];
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[employee-trigger-visibility-v1] ${msg}`);
}
function slug(project: string): string {
  return project.includes('narrow') ? 'narrow' : 'desktop';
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
async function shot(page: Page, ev: Evidence, name: string, locator?: Locator) {
  mkdirSync(SHOT_DIR, { recursive: true });
  const file = join(SHOT_DIR, `${slug(ev.project)}-${name}.png`);
  if (locator) {
    await locator.screenshot({ path: file });
  } else {
    await page.screenshot({ path: file, fullPage: true });
  }
  ev.screenshots.push(file);
}

// ── 真 API 前置：能力 + 员工 + 草稿版本（含 triggerConfig）+ 发布 ─────────────
async function createCapability(request: APIRequestContext, token: string, key: string) {
  const resp = await request.post(`${API_BASE}/api/capabilities`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      key, kind: 'skill', label: 'R351 定时运行可见性只读能力', visibility: 'global',
      manifest: { name: key, description: 'R351 真栈验收能力' },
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
      personaPrompt: '[r351] 定时运行可见性真栈验收：只读展示。',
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

// ── 真 PG seed 运行会话（契约 §5：run 会话可 seed，不启动 LLM/执行器）─────────
async function seedRun(input: {
  employeeId: string; versionId: string; kind: 'employee_run' | 'employee_chat';
  status: string; title: string; triggerSource: string; createdBy: string;
  minutesAgo: number; userId?: number | null;
}): Promise<SeededRun> {
  const principalKind = input.userId == null ? 'system' : 'user';
  // `agent_sessions.createdAt` 是 timestamp without time zone：按应用写入路径传 JS Date，
  // 由驱动按本地时区序列化（直接 SQL now() 会被当成 UTC 墙钟，读回偏移 8 小时）。
  const createdAt = new Date(Date.now() - input.minutesAgo * 60_000);
  const sessions = await dbQuery<{ id: string }>(
    `INSERT INTO "agent_sessions"
       ("kind", "status", "title", "triggerSource", "createdBy",
        "contextJson", "scopeJson", "createdAt", "updatedAt", "startedAt", "finishedAt")
     VALUES ($1, $2::varchar, $3, $4, $5, '{}'::jsonb, '{}'::jsonb,
             $6, $7, $8,
             CASE WHEN $2::varchar IN ('succeeded', 'failed', 'aborted', 'budget_exceeded')
                  THEN $9::timestamptz ELSE NULL END)
     RETURNING "id"`,
    [
      input.kind, input.status, input.title, input.triggerSource, input.createdBy,
      createdAt, createdAt, createdAt, createdAt,
    ],
  );
  const sessionId = sessions[0].id;
  const threads = await dbQuery<{ id: string }>(
    `INSERT INTO "agent_thread"
       ("employee_id", "principal_kind", "user_id", "employee_version_id", "session_id",
        "status", "last_active_at", "created_at", "updated_at",
        "session_capabilities", "session_resource_scope")
     VALUES ($1, $2, $3, $4, $5, 'idle', $6, $6, $6, '[]'::jsonb, 'global')
     RETURNING "id"`,
    [
      input.employeeId, principalKind, input.userId ?? null,
      input.versionId, sessionId, createdAt,
    ],
  );
  return {
    sessionId, threadId: threads[0].id, title: input.title,
    status: input.status, kind: input.kind,
  };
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

test('员工定时运行可见性真栈 L4：2 条定时计划 + 最近运行行 + 无触发器空态 / 双视口', async (
  { page, request }, testInfo,
) => {
  const ev: Evidence = {
    startedAt: new Date().toISOString(),
    project: testInfo.project.name,
    runTag: `${RUN_TAG}-${slug(testInfo.project.name)}-${Math.random().toString(36).slice(2, 6)}`,
    level: 'L4-browser-real-stack',
    steps: [],
    apiAssertions: {},
    dbAssertions: {},
    fixtures: null,
    seededRuns: [],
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

  const createdEmployeeIds: string[] = [];
  const seededSessionIds: string[] = [];
  try {
    // ── D1 真 API 前置 ───────────────────────────────────────────────────────
    const admin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
    const hdr = { Authorization: `Bearer ${admin.accessToken}` };
    const label = slug(ev.project);
    const capabilityKey = `r351.triggerpanel.${label}.${ev.runTag.replace(/[^a-zA-Z0-9]/g, '').slice(-8)}`;
    await createCapability(request, admin.accessToken, capabilityKey);

    const main: EmployeeFixture = {
      id: await createEmployee(request, admin.accessToken,
        `R351-定时-${label}-有触发器-${ev.runTag.slice(-6)}`, '定时运行验收员工'),
      name: '',
      versionId: '',
    };
    main.name = `R351-定时-${label}-有触发器-${ev.runTag.slice(-6)}`;
    createdEmployeeIds.push(main.id);
    main.versionId = await createPublishedVersion(
      request, admin.accessToken, main.id, capabilityKey,
      [
        { kind: 'cron', expression: CRON_DAILY, timezone: TZ_CN },
        { kind: 'cron', expression: CRON_EVENING, timezone: TZ_UTC },
      ],
      'R351 定时运行可见性真栈验收：2 条定时计划',
    );

    const empty: EmployeeFixture = {
      id: await createEmployee(request, admin.accessToken,
        `R351-定时-${label}-无触发器-${ev.runTag.slice(-6)}`, '无定时计划员工'),
      name: '',
      versionId: '',
    };
    empty.name = `R351-定时-${label}-无触发器-${ev.runTag.slice(-6)}`;
    createdEmployeeIds.push(empty.id);
    empty.versionId = await createPublishedVersion(
      request, admin.accessToken, empty.id, capabilityKey, [],
      'R351 定时运行可见性真栈验收：无触发器',
    );
    log(ev, `D1 ready: main=${main.id} (${main.name}), empty=${empty.id} (${empty.name})`);

    const triggersDb = await dbQuery<EmployeeTriggerRow>(
      `SELECT "id", "kind", "cron_expression" AS "cronExpression", "timezone",
              "enabled", "next_run_at" AS "nextRunAt", "last_run_at" AS "lastRunAt"
         FROM "employee_trigger" WHERE "employee_id" = $1 ORDER BY "created_at" ASC`,
      [main.id],
    );
    expect(triggersDb.length, '真 PG 主员工应有 2 条 employee_trigger').toBe(2);
    expect(triggersDb.map((row) => row.cronExpression).sort())
      .toEqual([CRON_DAILY, CRON_EVENING].sort());
    for (const row of triggersDb) {
      expect(row.enabled, `触发器 ${row.cronExpression} 应 enabled`).toBe(true);
      expect(row.nextRunAt, `触发器 ${row.cronExpression} next_run_at 非空`).not.toBeNull();
    }
    const emptyTriggersDb = await dbQuery<EmployeeTriggerRow>(
      `SELECT "id" FROM "employee_trigger" WHERE "employee_id" = $1`, [empty.id],
    );
    expect(emptyTriggersDb.length, '真 PG 无触发器员工应为 0 行').toBe(0);

    const adminDb = (await dbQuery<{ id: number; role: string; isActive: boolean }>(
      `SELECT "id", "role", "isActive" FROM "users" WHERE "username" = $1`, [ADMIN_USER],
    ))[0];
    expect(adminDb?.role, '临时 ADMIN 角色 admin').toBe('admin');
    expect(adminDb?.isActive, '临时 ADMIN active').toBe(true);

    // ── D2 真 PG seed 最近运行（含跨员工 / employee_chat 诱饵）─────────────────
    const runSucceeded = await seedRun({
      employeeId: main.id, versionId: main.versionId, kind: 'employee_run',
      status: 'succeeded', title: `R351 定时执行：生成晨报 ${ev.runTag.slice(-6)}`,
      triggerSource: TRIGGER_SOURCE, createdBy: 'system:employee_trigger', minutesAgo: 2,
    });
    const runFailed = await seedRun({
      employeeId: main.id, versionId: main.versionId, kind: 'employee_run',
      status: 'failed', title: `R351 定时执行：同步库存 ${ev.runTag.slice(-6)}`,
      triggerSource: TRIGGER_SOURCE, createdBy: 'system:employee_trigger', minutesAgo: 6,
    });
    const chatRun = await seedRun({
      employeeId: main.id, versionId: main.versionId, kind: 'employee_chat',
      status: 'succeeded', title: `R351-CHAT-SHOULD-NOT-SHOW-${ev.runTag.slice(-6)}`,
      triggerSource: `user:${ADMIN_USER}`, createdBy: `user:${ADMIN_USER}`,
      minutesAgo: 1, userId: adminDb?.id ?? null,
    });
    const decoyRun = await seedRun({
      employeeId: empty.id, versionId: empty.versionId, kind: 'employee_run',
      status: 'succeeded', title: `R351-DECOY-OTHER-EMPLOYEE-${ev.runTag.slice(-6)}`,
      triggerSource: TRIGGER_SOURCE, createdBy: 'system:employee_trigger', minutesAgo: 1,
    });
    ev.seededRuns = [runSucceeded, runFailed, chatRun, decoyRun];
    seededSessionIds.push(...ev.seededRuns.map((run) => run.sessionId));
    ev.fixtures = {
      mainEmployee: main,
      emptyEmployee: empty,
      adminUserId: adminDb?.id ?? null,
      capabilityKey,
    };

    const joinedDb = await dbQuery<{
      sessionId: string; kind: string; status: string; title: string; triggerSource: string;
    }>(
      `SELECT s."id" AS "sessionId", s."kind", s."status", s."title", s."triggerSource"
         FROM "agent_thread" t JOIN "agent_sessions" s ON s."id" = t."session_id"
        WHERE t."employee_id" = $1 ORDER BY s."createdAt" DESC`,
      [main.id],
    );
    expect(joinedDb.filter((row) => row.kind === 'employee_run').length,
      '真 PG 主员工应有 2 条 employee_run 会话').toBe(2);
    expect(joinedDb.filter((row) => row.kind === 'employee_chat').length,
      '真 PG 主员工应有 1 条 employee_chat 诱饵').toBe(1);
    log(ev, `D2 seeded: runs=${runSucceeded.sessionId},${runFailed.sessionId}; `
      + `chat=${chatRun.sessionId}; decoy=${decoyRun.sessionId}`);

    // ── D3 ADMIN 真 UI：员工列表 → 员工详情 →「定时运行」面板 ────────────────
    await browserLogin(page, ADMIN_USER, ADMIN_PASS);
    await openEmployeeDetailFromList(page, main);

    const panel = page.getByTestId('employee-trigger-panel');
    await expect(panel).toContainText('定时运行');
    await expect(panel).toContainText('定时计划');
    await expect(panel).toContainText('最近运行');
    await expect(scheduleRows(page), '定时计划应有 2 行').toHaveCount(2, { timeout: 20_000 });
    for (const [cron, timezone] of [
      [CRON_DAILY, TZ_CN], [CRON_EVENING, TZ_UTC],
    ] as const) {
      const row = scheduleRows(page).filter({ hasText: cron }).first();
      await expect(row, `定时计划行应含 ${cron}`).toBeVisible({ timeout: 15_000 });
      await expect(row).toContainText(timezone);
      await expect(row).toContainText('是');
      await expect(row).not.toContainText('—');
    }
    await expect(runRows(page), '最近运行应有 2 行（不含 employee_chat）')
      .toHaveCount(2, { timeout: 20_000 });
    const firstRunRow = runRows(page).first();
    await expect(firstRunRow, '最近运行按 createdAt DESC：首行应为最新 succeeded 行')
      .toContainText(runSucceeded.title);
    await expect(firstRunRow.locator('[data-status="succeeded"]')).toContainText(STATUS_SUCCEEDED);
    await expect(firstRunRow).toContainText(TRIGGER_SOURCE);
    const secondRunRow = runRows(page).nth(1);
    await expect(secondRunRow).toContainText(runFailed.title);
    await expect(secondRunRow.locator('[data-status="failed"]')).toContainText(STATUS_FAILED);
    await expect(secondRunRow).toContainText(TRIGGER_SOURCE);
    const runsTable = page.getByTestId('employee-trigger-runs-table');
    await expect(runsTable.getByText(chatRun.title), 'employee_chat 不应出现在最近运行')
      .toHaveCount(0);
    await expect(runsTable.getByText(decoyRun.title), '其它员工的 run 不应串入')
      .toHaveCount(0);
    ev.pageTexts.mainPanel = (await panel.innerText()).slice(0, 3000);
    await shot(page, ev, '1-trigger-panel');
    if (slug(ev.project) === 'narrow') {
      // narrow 视口下表格横向滚动：额外截一张「触发来源」列居中的图。
      const runsSection = page.getByTestId('employee-trigger-runs-section');
      const scroll = page.getByTestId('employee-trigger-runs-table')
        .locator('.ant-table-content').first();
      await scroll.evaluate((el) => {
        const header = Array.from(el.querySelectorAll('th'))
          .find((th) => th.textContent?.includes('触发来源'));
        el.scrollLeft = header ? Math.max(0, (header as HTMLElement).offsetLeft - 8) : 0;
      });
      await page.waitForTimeout(200);
      await shot(page, ev, '1b-runs-trigger-source', runsSection);
      await scroll.evaluate((el) => { el.scrollLeft = 0; });
    }

    const triggersResp = await request.get(
      `${API_BASE}/api/employees/${main.id}/triggers`, { headers: hdr },
    );
    expect(triggersResp.status(), `API triggers: ${await triggersResp.text().catch(() => '')}`)
      .toBe(200);
    const triggersApi = await unwrap<EmployeeTriggerRow[]>(triggersResp);
    expect(triggersApi.length, 'API triggers 应返回 2 条').toBe(2);
    expect(triggersApi.map((row) => row.cronExpression).sort())
      .toEqual([CRON_DAILY, CRON_EVENING].sort());
    expect(triggersApi.every((row) => row.enabled)).toBe(true);
    expect(triggersApi.every((row) => row.nextRunAt != null)).toBe(true);
    const runsResp = await request.get(
      `${API_BASE}/api/employees/${main.id}/runs?page=1&pageSize=20`, { headers: hdr },
    );
    expect(runsResp.status(), `API runs: ${await runsResp.text().catch(() => '')}`).toBe(200);
    const runsApi = await unwrap<EmployeeRunList>(runsResp);
    expect(runsApi.total, 'API runs total 应为 2').toBe(2);
    expect(runsApi.data.length, 'API runs data 应为 2 行').toBe(2);
    expect(runsApi.data.map((row) => row.title).sort())
      .toEqual([runSucceeded.title, runFailed.title].sort());
    expect(runsApi.page).toBe(1);
    expect(runsApi.pageSize).toBe(20);
    ev.apiAssertions.main = { triggers: triggersApi, runs: runsApi };
    ev.dbAssertions.main = {
      triggers: triggersDb,
      joinedSessions: joinedDb,
    };
    log(ev, 'D3 done: 面板 2 条定时计划 + 2 条最近运行可见（succeeded/failed + triggerSource）');

    // ── D4 无触发器员工空态 ─────────────────────────────────────────────────
    await openEmployeeDetailFromList(page, empty);
    const emptyPanel = page.getByTestId('employee-trigger-panel');
    await expect(emptyPanel).toContainText('定时运行');
    await expect(scheduleRows(page), '无触发器员工不应有定时计划行').toHaveCount(0);
    await expect(emptyPanel.getByText(EMPTY_TRIGGER_TEXT), '应显示「该员工没有定时计划」')
      .toBeVisible({ timeout: 20_000 });
    await expect(runRows(page), '无触发器员工最近运行应只有 1 条诱饵').toHaveCount(1);
    await expect(runRows(page).first()).toContainText(decoyRun.title);
    ev.pageTexts.emptyPanel = (await emptyPanel.innerText()).slice(0, 3000);
    await shot(page, ev, '2-empty-triggers');

    const emptyTriggersResp = await request.get(
      `${API_BASE}/api/employees/${empty.id}/triggers`, { headers: hdr },
    );
    expect(emptyTriggersResp.status()).toBe(200);
    const emptyTriggersApi = await unwrap<EmployeeTriggerRow[]>(emptyTriggersResp);
    expect(emptyTriggersApi.length, 'API 无触发器员工应返回 []').toBe(0);
    ev.apiAssertions.empty = { triggers: emptyTriggersApi };
    log(ev, 'D4 done: 无触发器员工显示「该员工没有定时计划」空态');
  } finally {
    await cleanupEmployees(createdEmployeeIds, seededSessionIds).catch((err) => {
      console.warn(`[employee-trigger-visibility-v1] cleanup failed: ${String(err)}`);
    });
  }

  // ── 证据收尾 ─────────────────────────────────────────────────────────────
  ev.gaps.push(
    '本旅程不启动执行器/LLM：run 会话按契约 §5 用真 PG seed（employee_run x2 + '
    + 'employee_chat 诱饵 x1 + 其它员工诱饵 x1），只证明员工详情页「定时运行」面板可读、'
    + '空态正确、跨员工/employee_chat 不串；不证明真实 cron 扫描触发或 LLM 执行。'
    + '员工/版本由真 API 前置创建；ADMIN 登录、员工列表搜索、员工详情与面板展示均为真 UI。',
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
