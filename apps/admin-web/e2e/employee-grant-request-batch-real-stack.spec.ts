/**
 * 员工授权体验 v2 · 批量审批真栈浏览器 L4 旅程（R350 切片 E）。
 * Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis；不启动 LLM/执行器。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium。手工执行：
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *   cd apps/admin-api && npm run build          # dist 需含 directory?q= 与 batch-approve/reject
 *   export ACF_ADMIN_USERNAME='acf-grantv2-admin-...'
 *   export ACF_ADMIN_PASSWORD='<一次性临时 ADMIN 口令>'
 *   node artifacts/verification/employee-grant-request-batch-v1/browser/temp-admin.mjs create
 *   cd apps/admin-web && npx playwright test \
 *     -c scripts/playwright.employee-grant-request-batch.config.ts
 *   node artifacts/verification/employee-grant-request-batch-v1/browser/temp-admin.mjs delete
 *
 * ## 旅程（契约 docs/plan/employee-grant-experience-v2.md §2.5）
 *   E1 真 API 前置：能力 → 4 个员工（研发 A/B、财务、运营）→ 草稿版本 → 发布；
 *      业务用户 A（无 grant）；临时 ADMIN（run 脚本库外创建）；真 PG 回读。
 *   E1 A 真 UI 登录 → 工作台「发现员工」→ 搜索「研发」→ 列表只剩研发员工
 *      （财务/运营被过滤）；清空恢复全量；截图 1。
 *   E2 A 在发现员工抽屉对研发 A、研发 B 各提交 1 条申请（真 UI）；ADMIN 真 UI
 *      登录 → 员工列表「授权申请」→ 勾选 2 条 pending →「批量批准」→ note →
 *      toast「成功 2 / 失败 0」→ 两条 pending 消失；截图 2。
 *   E3 A 刷新工作台「我的员工」出现 2 个员工；真 DB 2 条 grant active；
 *      真 audit 2 条 `employee.grant.request.approve`；截图 3。
 *   E4（可选）A 对财务/运营各发 1 条申请（真 API 造前置）→ ADMIN 真 UI 多选
 *      批量拒绝 → 两条申请 rejected、无 grant、2 条 reject 审计；A「我的申请」
 *      看到拒绝记录。为满足截图 ≤6 的硬上限，E4 不单独截图。
 *   双视口 desktop/narrow 各跑一遍；每视口截图 ≤3（合计 ≤6）+ evidence JSON。
 *
 * ## 反假绿（契约 §4）
 *   把 E2 的「抽屉内勾选 2 条 + 批量批准」临时改成逐条 approve API 直提交
 *   （见 `UI-BATCH-APPROVE-E2` 标记块），「toast 成功 2 / pending 行消失」断言
 *   必须转红；`cp` 逐字还原、sha256 一致后复跑双视口必须全绿。
 *   产物见 browser/anti-false-green.json。
 *
 * ## 边界
 *   不启动执行器/LLM：本旅程只证明用户从真 UI 搜索员工/提交申请、ADMIN 从真 UI
 *   多选批量批准/拒绝、批准后真 PG 新增 active grant 且 A 刷新工作台可见；不证明
 *   批准后的真实 LLM 会话（契约 §5 非目标）。员工/用户/版本为真 API 前置创建
 *   （账号导入不在本程）；ADMIN 登录、员工列表页、授权申请抽屉的勾选/批量确认、
 *   工作台发现抽屉的搜索/申请动作均为真 UI。
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect, test, type Page, type Locator, type APIRequestContext,
} from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3117';
const WEB_BASE = process.env.ACF_WEB_BASE ?? 'http://127.0.0.1:5184';
// 本机 dev 库 admin 口令与 .env 历史不一致：口令由进程 env 注入，临时 ADMIN 由
// run 脚本（browser/temp-admin.mjs）在库外一次性创建/删除，不写进仓库。
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD
  ?? process.env.E2E_INITIAL_ADMIN_PASSWORD
  ?? 'admin123';
// 业务用户口令：创建时写入，E1/E2/E3/E4 用同一口令登录。
const USER_PASS = process.env.ACF_GRANTV2_USER_PASSWORD ?? 'GrantV2@123456';
const APPLY_REASON = 'R350 真栈验收：批量审批需要开通（browser L4）';
const BATCH_APPROVE_NOTE = 'R350 真栈验收：批量批准开通';
const BATCH_REJECT_NOTE = 'R350 真栈验收：批量拒绝（本轮不开放）';

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(E2E_DIR, '..', '..', '..');
const API_DIR = join(REPO_ROOT, 'apps', 'admin-api');
const SHOT_DIR = join(
  REPO_ROOT, 'artifacts', 'verification', 'employee-grant-request-batch-v1', 'browser',
);
const RUN_TAG = process.env.ACF_GRANTV2_RUN_TAG ??
  `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

// ── 真 UI 文案（workbench.zh.ts / employeeList.zh.ts）────────────────────────
const SEARCH_KEYWORD = '研发';
const STATE_NONE = '可申请';
const STATE_PENDING = '待审批';
const MY_REQUEST_REJECTED = '已拒绝';
const APPLY_TOAST = '申请已提交，等待管理员审批';
const ADMIN_TRIGGER = '授权申请';
const BATCH_SUCCESS = '成功 2 / 失败 0';
const BATCH_APPROVE_LABEL = '批量批准';
const BATCH_REJECT_LABEL = '批量拒绝';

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
  host: process.env.ACF_DB_HOST ?? '127.0.0.1', port: Number(process.env.ACF_DB_PORT ?? 5432),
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

interface DbEmployeeRow { id: string; name: string; title: string | null; status: string; currentVersionId: string | null }
interface DbVersionRow { id: string; status: string; capabilitySet: string[] }
interface DbUserRow { id: number; username: string; role: string; isActive: boolean }
interface DbGrantRow {
  id: string; employeeId: string; userId: number; status: string; grantedBy: string | null;
  capabilitySubset: unknown; expiresAt: Date | string | null;
}
interface DbGrantRequestRow {
  id: string; employeeId: string; userId: number; status: string; reason: string | null;
  decisionNote: string | null; decidedBy: string | null; grantId: string | null;
  requestedAt: Date | string; decidedAt: Date | string | null;
}
interface DbAuditRow {
  id: number; action: string; resourceId: string | null; detail: Record<string, unknown> | null;
  userId: number | null; username: string | null; result: string;
}

async function dbEmployee(employeeId: string): Promise<DbEmployeeRow | null> {
  return (await dbQuery<DbEmployeeRow>(
    `SELECT "id", "name", "title", "status", "current_version_id" AS "currentVersionId" FROM "employee" WHERE "id" = $1`,
    [employeeId],
  ))[0] ?? null;
}
async function dbVersion(versionId: string): Promise<DbVersionRow | null> {
  return (await dbQuery<DbVersionRow>(
    `SELECT "id", "status", "capability_set" AS "capabilitySet" FROM "employee_version" WHERE "id" = $1`,
    [versionId],
  ))[0] ?? null;
}
async function dbUser(userId: number): Promise<DbUserRow | null> {
  return (await dbQuery<DbUserRow>(
    `SELECT "id", "username", "role", "isActive" FROM "users" WHERE "id" = $1`, [userId],
  ))[0] ?? null;
}
async function dbUserByUsername(username: string): Promise<DbUserRow | null> {
  return (await dbQuery<DbUserRow>(
    `SELECT "id", "username", "role", "isActive" FROM "users" WHERE "username" = $1`, [username],
  ))[0] ?? null;
}
/** 指定员工 × 用户的全部 grant 行（含历史，按时间升序）。 */
async function dbGrantRowsFor(employeeIds: string[], userId: number): Promise<DbGrantRow[]> {
  return dbQuery<DbGrantRow>(
    `SELECT "id", "employee_id" AS "employeeId", "user_id" AS "userId", "status", "granted_by" AS "grantedBy", "capability_subset" AS "capabilitySubset", "expiry_at" AS "expiresAt" FROM "employee_grant" WHERE "employee_id" = ANY($1::uuid[]) AND "user_id" = $2 ORDER BY "granted_at" ASC, "id" ASC`,
    [employeeIds, userId],
  );
}
async function dbGrantRequest(requestId: string): Promise<DbGrantRequestRow | null> {
  return (await dbQuery<DbGrantRequestRow>(
    `SELECT "id", "employee_id" AS "employeeId", "user_id" AS "userId", "status", "reason", "decision_note" AS "decisionNote", "decided_by" AS "decidedBy", "grant_id" AS "grantId", "requested_at" AS "requestedAt", "decided_at" AS "decidedAt" FROM "employee_grant_request" WHERE "id" = $1`,
    [requestId],
  ))[0] ?? null;
}
async function dbAuditRows(action: string, resourceId: string): Promise<DbAuditRow[]> {
  return dbQuery<DbAuditRow>(
    `SELECT "id", "action", "resourceId", "detail", "userId", "username", "result" FROM "audit_logs" WHERE "action" = $1 AND "resourceId" = $2 ORDER BY "id" ASC`,
    [action, resourceId],
  );
}

// ── 证据 ────────────────────────────────────────────────────────────────────
interface EmployeeFixture { id: string; name: string; title: string; versionId: string }
interface GrantRequestResponseDto {
  id: string; status: 'pending' | 'approved' | 'rejected'; grantId?: string; requestedAt?: string; decidedAt?: string;
}
interface BatchDecisionSuccessDto { id: string; status: 'approved' | 'rejected'; grantId?: string }
interface BatchDecisionFailureDto { id: string; errorCode: string }
interface BatchDecisionResponseDto {
  requested: number; succeeded: BatchDecisionSuccessDto[]; failed: BatchDecisionFailureDto[];
}
interface DirectoryItemDto {
  employeeId: string; name: string; title: string | null; grantState: 'granted' | 'pending' | 'none'; pendingRequestId: string | null;
}
interface DirectoryListDto { data: DirectoryItemDto[]; total: number; page: number; pageSize: number }
interface MyRequestDto {
  id: string; employeeName: string; status: 'pending' | 'approved' | 'rejected'; reason: string | null; decisionNote: string | null;
}
interface MyRequestListDto { data: MyRequestDto[]; total: number }
interface Evidence {
  startedAt: string; finishedAt?: string; project: string; runTag: string;
  level: 'L4-browser-real-stack'; steps: string[];
  apiAssertions: Record<string, unknown>; dbAssertions: Record<string, unknown>;
  employees: EmployeeFixture[]; capabilityKey: string; username: string; userId: number;
  adminUsername: string; adminUserId: number | null; baselinePending: number;
  requestIds: string[]; grantIds: string[]; rejectedRequestIds: string[];
  pageTexts: Record<string, string>; gaps: string[]; screenshots: string[]; pageErrors: string[];
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[employee-grant-request-batch-v1] ${msg}`);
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
async function shot(page: Page, ev: Evidence, name: string) {
  mkdirSync(SHOT_DIR, { recursive: true });
  const file = join(SHOT_DIR, `${slug(ev.project)}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  ev.screenshots.push(file);
}

async function adminSummary(request: APIRequestContext, token: string): Promise<number> {
  const resp = await request.get(`${API_BASE}/api/employee-grant-requests/summary`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(resp.status(), `summary: ${await resp.text().catch(() => '')}`).toBe(200);
  return (await unwrap<{ pending: number }>(resp)).pending;
}
/** 目录全量（可带 q）：pageSize=100 循环，返回聚合行与过滤后 total。 */
async function directoryList(request: APIRequestContext, token: string, q?: string): Promise<DirectoryListDto> {
  const rows: DirectoryItemDto[] = [];
  let expectedTotal = 0;
  let pageSize = 100;
  for (let page = 1; page <= 10; page += 1) {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (q) params.set('q', q);
    const resp = await request.get(`${API_BASE}/api/employee-desk/directory?${params.toString()}`,
      { headers: { Authorization: `Bearer ${token}` } });
    expect(resp.status(), `directory page ${page}: ${await resp.text().catch(() => '')}`).toBe(200);
    const list = await unwrap<DirectoryListDto>(resp);
    expectedTotal = list.total;
    pageSize = list.pageSize;
    rows.push(...(list.data ?? []));
    if (!list.data.length || page * list.pageSize >= list.total) break;
  }
  return { data: rows, total: expectedTotal, page: 1, pageSize };
}
async function directoryItem(
  request: APIRequestContext, token: string, employeeId: string, employeeName?: string,
): Promise<DirectoryItemDto | null> {
  // 传姓名时用 q 收敛到一页，避免共享 dev 库员工数超 100 后每行都翻页触发限流。
  return (await directoryList(request, token, employeeName)).data
    .find((row) => row.employeeId === employeeId) ?? null;
}
async function myRequests(request: APIRequestContext, token: string): Promise<MyRequestListDto> {
  const resp = await request.get(`${API_BASE}/api/employee-desk/access-requests?page=1&pageSize=50`,
    { headers: { Authorization: `Bearer ${token}` } });
  expect(resp.status(), `my requests: ${await resp.text().catch(() => '')}`).toBe(200);
  return unwrap<MyRequestListDto>(resp);
}

// ── 工作台 / 发现员工抽屉 ────────────────────────────────────────────────────
async function openWorkbenchRailIfNeeded(page: Page) {
  await page.getByTestId('workbench-shell').waitFor({ timeout: 20_000 });
  const railToggle = page.getByTestId('workbench-rail-toggle');
  if (await railToggle.isVisible().catch(() => false)) {
    await railToggle.click();
    await page.waitForTimeout(300);
  }
}
async function openDiscoverDrawer(page: Page) {
  await openWorkbenchRailIfNeeded(page);
  const trigger = page.getByTestId('workbench-employee-discover');
  await expect(trigger, '工作台应出现「发现员工」入口').toBeVisible({ timeout: 20_000 });
  await trigger.click();
  await expect(page.getByTestId('employee-directory-drawer'), '发现员工抽屉应打开').toBeVisible({ timeout: 15_000 });
  // antd Drawer 有滑入动画：等动画结束再操作/截图。
  await page.waitForTimeout(500);
}
function directoryRow(page: Page, employeeName: string): Locator {
  return page.getByTestId('employee-directory-row').filter({ hasText: employeeName }).first();
}
/** 目录默认 20/页且 dev 库已有历史员工：反复「加载更多」直到目标行出现。 */
async function ensureDirectoryRow(page: Page, employeeName: string): Promise<Locator> {
  await expect(page.getByTestId('employee-directory-loading')).toBeHidden({ timeout: 15_000 }).catch(() => undefined);
  const row = directoryRow(page, employeeName);
  const loadMore = page.getByTestId('employee-directory-load-more');
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (await row.count() && await row.isVisible().catch(() => false)) return row;
    if (!(await loadMore.isVisible().catch(() => false))) break;
    const next = page.waitForResponse(
      (r) => r.url().includes('/api/employee-desk/directory') && r.status() === 200,
      { timeout: 15_000 },
    );
    await loadMore.click();
    await next.catch(() => undefined);
    await page.waitForTimeout(100);
  }
  await expect(row, `发现员工抽屉应包含 ${employeeName}`).toBeVisible({ timeout: 20_000 });
  return row;
}
/** 把当前搜索结果的所有页加载完，返回可见行的文本快照。 */
async function loadAllDirectoryRows(page: Page): Promise<string[]> {
  await expect(page.getByTestId('employee-directory-loading')).toBeHidden({ timeout: 15_000 }).catch(() => undefined);
  const loadMore = page.getByTestId('employee-directory-load-more');
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (!(await loadMore.isVisible().catch(() => false))) break;
    const next = page.waitForResponse(
      (r) => r.url().includes('/api/employee-desk/directory') && r.status() === 200,
      { timeout: 15_000 },
    );
    await loadMore.click();
    await next.catch(() => undefined);
    await page.waitForTimeout(100);
  }
  return page.getByTestId('employee-directory-row').allInnerTexts();
}
/** antd v6 把 data-testid 落在 Input.Search 包裹根节点，真实 <input> 在内层。 */
function directorySearchInput(page: Page): Locator {
  return page.getByTestId('employee-directory-search').locator('input');
}
/** 输入关键词并回车，等待带 q 的目录响应。 */
async function searchDirectory(page: Page, query: string) {
  const input = directorySearchInput(page);
  await expect(input, '发现员工搜索框应出现').toBeVisible({ timeout: 15_000 });
  await input.fill(query);
  const wait = page.waitForResponse((r) => r.url().includes('/api/employee-desk/directory')
    && r.status() === 200 && new URL(r.url()).searchParams.get('q') === query, { timeout: 20_000 });
  await input.press('Enter');
  await wait;
  await expect(page.getByTestId('employee-directory-loading')).toBeHidden({ timeout: 15_000 }).catch(() => undefined);
  await page.waitForTimeout(200);
}
/** 清空搜索（allowClear/删空自动恢复全量），等待不带 q 的目录响应。 */
async function clearDirectorySearch(page: Page) {
  const input = directorySearchInput(page);
  await expect(input, '发现员工搜索框应出现').toBeVisible({ timeout: 15_000 });
  const wait = page.waitForResponse((r) => r.url().includes('/api/employee-desk/directory')
    && r.status() === 200 && !new URL(r.url()).searchParams.has('q'), { timeout: 20_000 });
  await input.fill('');
  await wait;
  await expect(page.getByTestId('employee-directory-loading')).toBeHidden({ timeout: 15_000 }).catch(() => undefined);
  await page.waitForTimeout(200);
}
async function applyViaDirectory(page: Page, employee: EmployeeFixture, ev: Evidence): Promise<GrantRequestResponseDto> {
  await searchDirectory(page, employee.name);
  const row = await ensureDirectoryRow(page, employee.name);
  await expect(row, `发现员工抽屉应包含 ${employee.name}`).toBeVisible({ timeout: 20_000 });
  const status = row.getByTestId('employee-directory-status');
  await expect(status, '申请前目录行状态应为可申请').toHaveAttribute('data-grant-state', 'none');
  await expect(status).toContainText(STATE_NONE);
  const apply = row.getByTestId('employee-directory-apply');
  await expect(apply, '可申请行应有「申请开通」按钮').toBeVisible({ timeout: 10_000 });
  await apply.click();

  const reason = page.getByTestId('employee-directory-reason');
  await expect(reason, '申请理由输入框应出现').toBeVisible({ timeout: 10_000 });
  await reason.fill(APPLY_REASON);
  const postRequest = page.waitForResponse(
    (r) => r.url().includes(`/api/employee-desk/${employee.id}/access-requests`)
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await page.getByTestId('employee-directory-apply-confirm').click();
  const resp = await postRequest;
  expect(resp.status(), `UI 提交申请应 201：${await resp.text().catch(() => '')}`).toBe(201);
  const body = await unwrap<GrantRequestResponseDto>(resp);
  expect(body.status, '申请响应 status').toBe('pending');
  expect(body.id, '申请响应应带 request id').toBeTruthy();
  const posted = JSON.parse(resp.request().postData() ?? '{}') as { reason?: string };
  expect(posted.reason, 'POST 载荷 reason 必须等于抽屉输入').toBe(APPLY_REASON);
  ev.apiAssertions[`apply:${employee.name}`] = {
    employeeId: employee.id, status: resp.status(), request: posted, response: body,
  };
  const toast = page.locator('.ant-message-notice').filter({ hasText: APPLY_TOAST }).first();
  await expect(toast, '申请成功 toast 应出现').toBeVisible({ timeout: 15_000 });
  // 成功回调按当前搜索词刷新第 1 页：再等一次行出现并断言待审批。
  const statusAfter = (await ensureDirectoryRow(page, employee.name)).getByTestId('employee-directory-status');
  await expect(statusAfter, '申请成功后行状态应变「待审批」').toHaveAttribute('data-grant-state', 'pending', { timeout: 15_000 });
  await expect(statusAfter).toContainText(STATE_PENDING);
  return body;
}

// ── ADMIN 员工列表 / 授权申请抽屉 ─────────────────────────────────────────────
async function openGrantRequestsDrawer(page: Page) {
  await page.goto('/employees');
  const trigger = page.getByTestId('employee-grant-requests-trigger');
  await expect(trigger, '员工列表页应有「授权申请」入口').toBeVisible({ timeout: 20_000 });
  await expect(trigger).toContainText(ADMIN_TRIGGER);
  const ready = page.waitForResponse(
    (r) => r.url().includes('/api/employee-grant-requests') && r.status() === 200,
    { timeout: 20_000 },
  );
  await trigger.click();
  await ready.catch(() => undefined);
  await expect(page.getByTestId('employee-grant-requests-drawer'), '授权申请抽屉应打开').toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);
}
function grantRequestRow(page: Page, employeeName: string, username: string): Locator {
  return page.getByTestId('grant-request-row').filter({ hasText: employeeName })
    .filter({ hasText: username }).first();
}
async function selectPendingRows(page: Page, rows: Locator[]) {
  for (const row of rows) {
    const checkbox = row.locator('.ant-checkbox-input');
    await expect(checkbox, 'pending 行应有可勾选 checkbox').toBeAttached({ timeout: 10_000 });
    await checkbox.check({ force: true });
  }
}
async function clickBatchConfirm(modal: Locator, action: 'approve' | 'reject') {
  const byId = modal.locator('#grant-request-batch-confirm-ok');
  if (await byId.count()) { await byId.first().click(); return; }
  const primary = modal.locator('.ant-btn-primary');
  if (await primary.count()) { await primary.first().click(); return; }
  await modal.getByRole('button', {
    name: action === 'approve' ? BATCH_APPROVE_LABEL : BATCH_REJECT_LABEL,
  }).click();
}
interface BatchUiInput { employeeNames: string[]; requestIds: string[]; note: string; ev: Evidence }
/** E2/E4 正常路径：抽屉 pending 行 → 勾选 → 工具栏批量按钮 → note → 确认。 */
async function batchDecisionViaUi(
  page: Page, p: Provisioned, action: 'approve' | 'reject', input: BatchUiInput,
): Promise<BatchDecisionResponseDto> {
  const rows = input.employeeNames.map((name) => grantRequestRow(page, name, p.username));
  for (const row of rows) {
    await expect(row, 'ADMIN 抽屉应出现 pending 行').toBeVisible({ timeout: 20_000 });
    await expect(row).toHaveAttribute('data-status', 'pending');
  }

  // ── 选择：antd rowSelection，仅 pending 可选 ──
  await selectPendingRows(page, rows);
  const toolbar = page.getByTestId('grant-requests-batch-toolbar');
  await expect(toolbar, '批量工具条应出现').toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('grant-requests-batch-selected-count'),
    '勾选 2 条后应显示「已选 2 条」').toContainText('已选 2 条', { timeout: 10_000 });
  const batchButton = page.getByTestId(
    action === 'approve' ? 'grant-requests-batch-approve' : 'grant-requests-batch-reject',
  );
  await expect(batchButton).toBeEnabled({ timeout: 10_000 });
  await batchButton.click();

  const modal = page.locator('.ant-modal:visible')
    .filter({ has: page.getByTestId('grant-request-batch-modal') }).first();
  await expect(modal, '批量确认弹窗应打开').toBeVisible({ timeout: 15_000 });
  await modal.getByTestId('grant-request-note').fill(input.note);
  const endpoint = action === 'approve' ? 'batch-approve' : 'batch-reject';
  const postDecision = page.waitForResponse(
    (r) => r.url().includes(`/api/employee-grant-requests/${endpoint}`)
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await clickBatchConfirm(modal, action);
  const resp = await postDecision;
  expect([200, 201], `UI 批量${action}应成功：${await resp.text().catch(() => '')}`).toContain(resp.status());
  const body = await unwrap<BatchDecisionResponseDto>(resp);
  expect(body.requested, '批量响应 requested').toBe(2);
  expect(body.succeeded.length, `批量${action}成功条数`).toBe(2);
  expect(body.failed, `批量${action}不应有失败项`).toEqual([]);
  const posted = JSON.parse(resp.request().postData() ?? '{}') as { ids?: string[]; note?: string };
  expect([...(posted.ids ?? [])].sort(), 'UI 请求 ids 与两条申请一致').toEqual([...input.requestIds].sort());
  expect(posted.note, 'UI 请求 note 逐字一致').toBe(input.note);
  input.ev.apiAssertions[`batch${action === 'approve' ? 'Approve' : 'Reject'}`] = {
    status: resp.status(), request: posted, response: body,
  };
  return body;
}

// ── 反假绿变异专用：逐条 approve API 直提交（正常路径绝不调用）──────────────
export async function apiSingleApproveBoth(
  request: APIRequestContext,
  p: Provisioned,
  requestIds: string[],
  ev: Evidence,
): Promise<BatchDecisionResponseDto> {
  const succeeded: BatchDecisionSuccessDto[] = [];
  for (const id of requestIds) {
    const resp = await request.post(
      `${API_BASE}/api/employee-grant-requests/${id}/approve`,
      {
        headers: { Authorization: `Bearer ${p.adminToken}` },
        data: { note: 'R350 anti-false-green mutant: single approve API' },
      },
    );
    expect([200, 201], `mutant single approve: ${await resp.text().catch(() => '')}`)
      .toContain(resp.status());
    const body = await unwrap<GrantRequestResponseDto>(resp);
    succeeded.push({ id, status: 'approved', grantId: body.grantId });
  }
  log(ev, 'ANTI-FALSE-GREEN MUTANT: E2 改为逐条 approve API 直提交，绕过抽屉勾选与批量按钮');
  return { requested: 2, succeeded, failed: [] };
}

interface Provisioned {
  employees: EmployeeFixture[]; capabilityKey: string; username: string; userId: number;
  adminToken: string; adminUserId: number | null; userToken: string; baselinePending: number;
}

/** E1 前置：能力 → 4 个员工（研发 A/B、财务、运营）→ 发布 → 业务用户 A + 临时 ADMIN。 */
async function provisionAsAdmin(request: APIRequestContext, ev: Evidence, suffix: string): Promise<Provisioned> {
  const admin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
  const hdr = { Authorization: `Bearer ${admin.accessToken}` };
  const label = slug(ev.project);
  const prefix = `gbatch-${label}-${suffix}`;
  const username = `${prefix}-user`;
  const capabilityKey = `gbatch.${label}.${suffix}`;

  // 1) 能力：发布版本的能力集非空且 key 真实存在。
  const capResp = await request.post(`${API_BASE}/api/capabilities`, {
    headers: hdr,
    data: { key: capabilityKey, kind: 'skill', label: '批量审批验收只读能力', visibility: 'global',
      manifest: { name: capabilityKey, description: 'R350 真栈验收能力' } },
  });
  expect(capResp.status(), `create capability: ${await capResp.text().catch(() => '')}`).toBe(201);

  // 2) 员工 + 草稿版本 + 发布（目录要求员工 published 且 currentVersion published）。
  const specs = [
    { name: `研发-${prefix}-甲`, title: '研发工程师' },
    { name: `研发-${prefix}-乙`, title: '研发工程师' },
    { name: `财务-${prefix}-丙`, title: '财务专员' },
    { name: `运营-${prefix}-丁`, title: '运营专员' },
  ];
  const employees: EmployeeFixture[] = [];
  for (const spec of specs) {
    const empResp = await request.post(`${API_BASE}/api/employees`, {
      headers: hdr, data: { name: spec.name, title: spec.title },
    });
    expect(empResp.status(), `create employee ${spec.name}: ${await empResp.text().catch(() => '')}`).toBe(201);
    const employee = await unwrap<{ id: string }>(empResp);
    const draftResp = await request.post(`${API_BASE}/api/employees/${employee.id}/versions`, {
      headers: hdr,
      data: { personaPrompt: `[r350] ${spec.name} 只做只读能力演示。`, capabilitySet: [capabilityKey],
        changelog: 'R350 批量审批真栈验收初版' },
    });
    expect(draftResp.status(), `create draft ${spec.name}: ${await draftResp.text().catch(() => '')}`).toBe(201);
    const draft = await unwrap<{ id: string }>(draftResp);
    const pubResp = await request.post(
      `${API_BASE}/api/employees/${employee.id}/versions/${draft.id}/publish`,
      { headers: hdr, data: { changelog: 'R350 批量审批真栈验收发布' } },
    );
    expect(pubResp.status(), `publish ${spec.name}: ${await pubResp.text().catch(() => '')}`).toBe(201);
    const published = await unwrap<{ id: string; status: string }>(pubResp);
    expect(published.status).toBe('published');
    employees.push({ id: employee.id, name: spec.name, title: spec.title, versionId: published.id });
    log(ev, `employee ready: ${employee.id} (${spec.name})`);
  }

  // 3) 业务用户 A（无 grant，E1 才能看到「可申请」）。
  const userResp = await request.post(`${API_BASE}/api/users`, {
    headers: hdr, data: { username, email: `${username}@autoflow.local`, password: USER_PASS, role: 'user' },
  });
  expect(userResp.status(), `create user ${username}: ${await userResp.text().catch(() => '')}`).toBe(201);
  const user = await unwrap<{ id: number }>(userResp);
  log(ev, `user ready: ${username} (id=${user.id})`);

  const targetLogin = await apiLogin(request, username, USER_PASS);
  const baselinePending = await adminSummary(request, admin.accessToken);
  return {
    employees, capabilityKey, username, userId: user.id, adminToken: admin.accessToken,
    adminUserId: admin.user?.id ?? null, userToken: targetLogin.accessToken, baselinePending,
  };
}

async function createRequestViaApi(
  request: APIRequestContext, token: string, employee: EmployeeFixture,
): Promise<GrantRequestResponseDto> {
  const resp = await request.post(
    `${API_BASE}/api/employee-desk/${employee.id}/access-requests`,
    { headers: { Authorization: `Bearer ${token}` }, data: { reason: APPLY_REASON } },
  );
  expect(resp.status(), `API 申请 ${employee.name}: ${await resp.text().catch(() => '')}`).toBe(201);
  const body = await unwrap<GrantRequestResponseDto>(resp);
  expect(body.status, 'API 申请应为 pending').toBe('pending');
  return body;
}

test('员工授权体验 v2 真栈 L4：目录搜索 → 2 条申请 → ADMIN 多选批量批准 → A 工作台可见 / 批量拒绝', async (
  { page, browser, request }, testInfo,
) => {
  const ev: Evidence = {
    startedAt: new Date().toISOString(),
    project: testInfo.project.name,
    runTag: `${RUN_TAG}-${slug(testInfo.project.name)}-${Math.random().toString(36).slice(2, 6)}`,
    level: 'L4-browser-real-stack',
    steps: [],
    apiAssertions: {},
    dbAssertions: {},
    employees: [],
    capabilityKey: '',
    username: '',
    userId: 0,
    adminUsername: ADMIN_USER,
    adminUserId: null,
    baselinePending: 0,
    requestIds: [],
    grantIds: [],
    rejectedRequestIds: [],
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

  // ── E1 前置：真 API 就位 + 真 PG 回读 ─────────────────────────────────────
  const p = await provisionAsAdmin(request, ev, ev.runTag);
  ev.employees = p.employees;
  ev.capabilityKey = p.capabilityKey;
  ev.username = p.username;
  ev.userId = p.userId;
  ev.baselinePending = p.baselinePending;

  for (const fixture of p.employees) {
    const employeeDb = await dbEmployee(fixture.id);
    const versionDb = await dbVersion(fixture.versionId);
    expect(employeeDb?.status, `真 PG 员工 ${fixture.name} 应为 published`).toBe('published');
    expect(employeeDb?.currentVersionId, `真 PG 员工 ${fixture.name} currentVersion`)
      .toBe(fixture.versionId);
    expect(versionDb?.status, `真 PG 版本 ${fixture.name} 应为 published`).toBe('published');
    expect(versionDb?.capabilitySet, '版本能力集含验收能力').toContain(p.capabilityKey);
  }
  const userDb = await dbUser(p.userId);
  expect(userDb?.username, '真 PG 业务用户 A 存在').toBe(p.username);
  expect(userDb?.role, '业务用户 A 角色 user').toBe('user');
  expect(userDb?.isActive, '业务用户 A active').toBe(true);
  const adminDb = await dbUserByUsername(ADMIN_USER);
  expect(adminDb?.role, '临时 ADMIN 角色 admin').toBe('admin');
  expect(adminDb?.isActive, '临时 ADMIN active').toBe(true);
  // login 响应不一定带 user.id；以 DB username 回读为唯一来源。
  p.adminUserId = adminDb?.id ?? null;
  ev.adminUserId = p.adminUserId;
  const grantsBefore = await dbGrantRowsFor(
    p.employees.map((employee) => employee.id), p.userId,
  );
  expect(grantsBefore.length, 'E1 A 不应有 grant').toBe(0);
  for (const fixture of p.employees) {
    const dirBefore = await directoryItem(request, p.userToken, fixture.id, fixture.name);
    expect(dirBefore?.grantState, `E1 目录 ${fixture.name} grantState 应为 none`).toBe('none');
    expect(dirBefore?.pendingRequestId, `E1 目录 ${fixture.name} pendingRequestId 应为 null`)
      .toBeNull();
  }
  ev.dbAssertions.afterProvision = {
    employees: p.employees.map((fixture) => fixture.id),
    user: userDb,
    admin: adminDb,
  };
  ev.apiAssertions.provision = {
    employees: p.employees,
    capabilityKey: p.capabilityKey,
    username: p.username,
    userId: p.userId,
    baselinePending: p.baselinePending,
  };
  log(ev, `E1 ready: employees=${p.employees.map((e) => e.id).join(',')}, `
    + `user=${p.userId}, baselinePending=${p.baselinePending}`);

  // ── E1 A 真 UI：工作台 → 发现员工 → 搜索「研发」→ 只显示研发；清空恢复 ─────
  await browserLogin(page, p.username, USER_PASS);
  await page.goto('/workbench');
  p.baselinePending = await adminSummary(request, p.adminToken);
  ev.baselinePending = p.baselinePending;
  await openDiscoverDrawer(page);

  await searchDirectory(page, SEARCH_KEYWORD);
  const filteredRows = await loadAllDirectoryRows(page);
  const rd1 = p.employees[0];
  const rd2 = p.employees[1];
  const finance = p.employees[2];
  const ops = p.employees[3];
  await expect(directoryRow(page, rd1.name), '搜索研发应包含研发 A').toBeVisible({
    timeout: 20_000,
  });
  await expect(directoryRow(page, rd2.name), '搜索研发应包含研发 B').toBeVisible({
    timeout: 20_000,
  });
  expect(filteredRows.length, '搜索「研发」应有结果').toBeGreaterThanOrEqual(2);
  for (const text of filteredRows) {
    expect(text, `搜索「研发」后每行都应命中研发：${text}`).toContain(SEARCH_KEYWORD);
  }
  expect(await directoryRow(page, finance.name).count(), '搜索「研发」不应出现财务员工').toBe(0);
  expect(await directoryRow(page, ops.name).count(), '搜索「研发」不应出现运营员工').toBe(0);
  const filteredApi = await directoryList(request, p.userToken, SEARCH_KEYWORD);
  expect(filteredApi.data.some((row) => row.employeeId === rd1.id),
    'API 搜索应包含研发 A').toBe(true);
  expect(filteredApi.data.some((row) => row.employeeId === rd2.id),
    'API 搜索应包含研发 B').toBe(true);
  expect(filteredApi.data.some((row) => row.employeeId === finance.id),
    'API 搜索不应包含财务员工').toBe(false);
  ev.apiAssertions.directorySearch = {
    q: SEARCH_KEYWORD, total: filteredApi.total, employeeIds: filteredApi.data.map((r) => r.employeeId),
  };
  ev.pageTexts.directorySearch = (await page.getByTestId('employee-directory-drawer')
    .innerText()).slice(0, 2000);
  // 「加载更多」会把抽屉滚动到底；截图前回到顶部，让搜索框与过滤结果同框。
  await directorySearchInput(page).scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await shot(page, ev, '1-directory-search');

  await clearDirectorySearch(page);
  const clearedRows = await loadAllDirectoryRows(page);
  const financeRow = await ensureDirectoryRow(page, finance.name);
  await expect(financeRow, '清空搜索后应恢复全量并出现财务员工').toBeVisible({
    timeout: 20_000,
  });
  expect(clearedRows.length, '清空搜索后行数应不少于过滤结果').toBeGreaterThanOrEqual(
    filteredRows.length,
  );
  const clearedApi = await directoryList(request, p.userToken);
  expect(clearedApi.total, '清空搜索后 total 应不少于过滤后 total')
    .toBeGreaterThanOrEqual(filteredApi.total);
  expect(clearedApi.data.some((row) => row.employeeId === finance.id),
    '清空搜索 API 应包含财务员工').toBe(true);
  ev.apiAssertions.directoryCleared = {
    total: clearedApi.total, employeeIds: clearedApi.data.map((r) => r.employeeId),
  };
  ev.pageTexts.directoryCleared = (await page.getByTestId('employee-directory-drawer')
    .innerText()).slice(0, 2000);
  log(ev, `E1 done: 搜索「${SEARCH_KEYWORD}」${filteredRows.length} 行只含研发，清空恢复 `
    + `${clearedApi.total} 条`);

  // ── E2 A 真 UI：对研发 A/B 各提交 1 条申请 ─────────────────────────────────
  const applied1 = await applyViaDirectory(page, rd1, ev);
  const applied2 = await applyViaDirectory(page, rd2, ev);
  const requestIds = [applied1.id, applied2.id];
  ev.requestIds = requestIds;
  for (const id of requestIds) {
    const pendingDb = await dbGrantRequest(id);
    expect(pendingDb?.status, `E2 真 DB 申请 ${id} 应为 pending`).toBe('pending');
    expect(pendingDb?.reason, 'E2 真 DB reason 逐字一致').toBe(APPLY_REASON);
    expect(pendingDb?.grantId, 'pending 不应有 grantId').toBeNull();
    const createAudits = await dbAuditRows('employee.grant.request.create', id);
    expect(createAudits.length, `E2 真审计 create ${id} 应 1 行`).toBe(1);
    expect(createAudits[0].detail?.reason, 'create 审计 detail.reason').toBe(APPLY_REASON);
    expect(createAudits[0].username, 'create 审计 actor 应为 A').toBe(p.username);
  }
  const myAfterApply = await myRequests(request, p.userToken);
  expect(myAfterApply.data.filter((row) => requestIds.includes(row.id) && row.status === 'pending')
    .length, 'E2 我的申请应包含 2 条 pending').toBe(2);
  ev.dbAssertions.afterApply = {
    requests: await Promise.all(requestIds.map((id) => dbGrantRequest(id))),
  };
  log(ev, `E2a done: A 从发现员工提交 2 条申请 ${requestIds.join(',')}`);

  // ── E2 ADMIN 真 UI：勾选 2 条 pending → 批量批准 → toast 成功 2 → 行消失 ───
  const adminContext = await browser.newContext({
    baseURL: WEB_BASE,
    viewport: page.viewportSize() ?? undefined,
  });
  const adminPage = await adminContext.newPage();
  const adminPageErrors: Error[] = [];
  adminPage.on('pageerror', (e) => adminPageErrors.push(e));
  try {
    await adminPage.addInitScript(() => {
      localStorage.setItem('autoflow-lang', 'zh');
    });
    await browserLogin(adminPage, ADMIN_USER, ADMIN_PASS);
    await openGrantRequestsDrawer(adminPage);
    const trigger = adminPage.getByTestId('employee-grant-requests-trigger');
    await expect(trigger, 'A 申请后授权申请角标应显示非 0').toContainText(/授权申请 \(\d+\)/);
    const adminRow1 = grantRequestRow(adminPage, rd1.name, p.username);
    const adminRow2 = grantRequestRow(adminPage, rd2.name, p.username);
    await expect(adminRow1, 'ADMIN 抽屉应出现研发 A pending 行').toBeVisible({
      timeout: 20_000,
    });
    await expect(adminRow2, 'ADMIN 抽屉应出现研发 B pending 行').toBeVisible({
      timeout: 20_000,
    });
    ev.pageTexts.adminPending = (await adminPage.getByTestId('employee-grant-requests-drawer')
      .innerText()).slice(0, 2000);
    const summaryAfterApply = await adminSummary(request, p.adminToken);
    expect(summaryAfterApply, 'A 申请后 summary.pending 至少 +2')
      .toBeGreaterThanOrEqual(p.baselinePending + 2);

    // ── UI-BATCH-APPROVE-E2-BEGIN ──
    const approval = await batchDecisionViaUi(adminPage, p, 'approve', {
      employeeNames: [rd1.name, rd2.name],
      requestIds,
      note: BATCH_APPROVE_NOTE,
      ev,
    });
    // ── UI-BATCH-APPROVE-E2-END ──
    expect(approval.succeeded.length, '批量批准成功 2 条').toBe(2);

    // 反假绿核心断言：只有抽屉内勾选 + 批量批准真的成功才出现 toast、pending 行消失。
    await expect(
      adminPage.locator('.ant-message-notice').filter({ hasText: BATCH_SUCCESS }).first(),
      '批量批准 toast「成功 2 / 失败 0」应出现（反假绿锚点）',
    ).toBeVisible({ timeout: 15_000 });
    await expect(adminRow1, 'pending 行 1 批量批准后应消失（反假绿锚点）')
      .toBeHidden({ timeout: 20_000 });
    await expect(adminRow2, 'pending 行 2 批量批准后应消失（反假绿锚点）')
      .toBeHidden({ timeout: 20_000 });
    await expect(adminPage.getByTestId('grant-request-batch-modal'),
      '批量批准确认弹窗应关闭').toBeHidden({ timeout: 15_000 });
    const summaryAfterApprove = await adminSummary(request, p.adminToken);
    expect(summaryAfterApprove, '批量批准后 summary.pending 应 -2')
      .toBe(summaryAfterApply - 2);
    await expect(trigger, '批量批准后角标应刷新')
      .toContainText(`授权申请 (${summaryAfterApprove})`, { timeout: 15_000 });
    ev.pageTexts.adminAfterBatch = (await adminPage.getByTestId('employee-grant-requests-drawer')
      .innerText()).slice(0, 2000);
    await shot(adminPage, ev, '2-admin-batch-approved');

    // 真 DB + 真审计：2 条申请 approved、2 条 grant active、2 条 approve 审计。
    const grantsAfter = await dbGrantRowsFor([rd1.id, rd2.id], p.userId);
    expect(grantsAfter.length, '批量批准后真 DB 应有 2 条 grant').toBe(2);
    const grantByEmployee = new Map(grantsAfter.map((grant) => [grant.employeeId, grant]));
    const approvedRequests: DbGrantRequestRow[] = [];
    for (let index = 0; index < requestIds.length; index += 1) {
      const requestId = requestIds[index];
      const employee = p.employees[index];
      const success = approval.succeeded.find((row) => row.id === requestId);
      expect(success, `批量响应应包含申请 ${requestId}`).toBeTruthy();
      const approvedDb = await dbGrantRequest(requestId);
      expect(approvedDb?.status, `真 DB 申请 ${requestId} 应为 approved`).toBe('approved');
      expect(approvedDb?.decidedBy, 'approved decidedBy 应为临时 ADMIN').toBe(ADMIN_USER);
      expect(approvedDb?.decisionNote, 'approved decisionNote 为批量 note')
        .toBe(BATCH_APPROVE_NOTE);
      expect(approvedDb?.grantId, '申请 grantId 与响应一致').toBe(success?.grantId);
      approvedRequests.push(approvedDb!);
      const grant = grantByEmployee.get(employee.id);
      expect(grant, `真 DB 应存在 ${employee.name} 的 grant`).toBeTruthy();
      expect(grant?.status, `真 DB grant ${employee.name} 应 active`).toBe('active');
      expect(grant?.id, `grant id 与申请关联 ${employee.name}`).toBe(success?.grantId);
      expect(grant?.grantedBy, 'grant grantedBy 应为临时 ADMIN').toBe(ADMIN_USER);
      expect(grant?.expiresAt, '默认 grant 不过期').toBeNull();
      const approveAudits = await dbAuditRows('employee.grant.request.approve', requestId);
      expect(approveAudits.length, `真审计 approve ${requestId} 应 1 行`).toBe(1);
      const detail = approveAudits[0].detail ?? {};
      expect(detail.requestId, 'approve 审计 detail.requestId').toBe(requestId);
      expect(detail.employeeId, 'approve 审计 detail.employeeId').toBe(employee.id);
      expect(detail.userId, 'approve 审计 detail.userId').toBe(p.userId);
      expect(detail.grantId, 'approve 审计 detail.grantId').toBe(success?.grantId);
      expect(detail.note, 'approve 审计 detail.note 为批量 note').toBe(BATCH_APPROVE_NOTE);
    }
    ev.grantIds = approval.succeeded.map((row) => row.grantId ?? '');
    ev.dbAssertions.afterBatchApprove = {
      requests: approvedRequests,
      grants: grantsAfter,
      audits: await Promise.all(
        requestIds.map((id) => dbAuditRows('employee.grant.request.approve', id)),
      ),
    };
    for (const employee of [rd1, rd2]) {
      const dirAfter = await directoryItem(request, p.userToken, employee.id, employee.name);
      expect(dirAfter?.grantState, `批量批准后目录 ${employee.name} 应为 granted`)
        .toBe('granted');
    }
    log(ev, `E2 done: 批量批准 2 条，grant=${ev.grantIds.join(',')}，audit=2`);

    // ── E3 A 刷新工作台 →「我的员工」出现 2 个员工；真 DB grant active ────────
    await page.reload();
    await openWorkbenchRailIfNeeded(page);
    const workbenchSection = page.getByTestId('workbench-employees');
    await expect(workbenchSection, 'E3 A 刷新后「我的员工」区应渲染').toBeVisible({
      timeout: 20_000,
    });
    for (const employee of [rd1, rd2]) {
      const employeeRow = workbenchSection.getByTestId('workbench-rail-employee')
        .filter({ hasText: employee.name }).first();
      await expect(employeeRow, `E3「我的员工」应出现 ${employee.name}`).toBeVisible({
        timeout: 20_000,
      });
    }
    const deskResp = await request.get(`${API_BASE}/api/employee-desk?page=1&pageSize=100`, {
      headers: { Authorization: `Bearer ${p.userToken}` },
    });
    expect(deskResp.status(), `E3 desk: ${await deskResp.text().catch(() => '')}`).toBe(200);
    const desk = await unwrap<{
      data: Array<{ employeeId: string; grant: { id: string } }>;
    }>(deskResp);
    for (let index = 0; index < 2; index += 1) {
      const employee = p.employees[index];
      const deskItem = desk.data.find((row) => row.employeeId === employee.id);
      expect(deskItem?.grant.id, `E3 API 工位列表应含 ${employee.name} 且 grant id 正确`)
        .toBe(ev.grantIds[index]);
    }
    const grantsE3 = await dbGrantRowsFor([rd1.id, rd2.id], p.userId);
    expect(grantsE3.length, 'E3 真 DB grant 行数 2').toBe(2);
    for (const grant of grantsE3) {
      expect(grant.status, 'E3 真 DB grant active').toBe('active');
    }
    ev.pageTexts.workbenchGranted = (await workbenchSection.innerText()).slice(0, 1600);
    await shot(page, ev, '3-workbench-two-employees');
    log(ev, 'E3 done: A 刷新工作台可见 2 个员工，真 DB 2 条 grant active');

    // ── E4（可选）ADMIN 多选批量拒绝 → A 的申请记录 rejected、无 grant ────────
    const rejectedFixtures = [finance, ops];
    const rejectRequests: GrantRequestResponseDto[] = [];
    for (const employee of rejectedFixtures) {
      rejectRequests.push(await createRequestViaApi(request, p.userToken, employee));
    }
    ev.rejectedRequestIds = rejectRequests.map((row) => row.id);
    ev.apiAssertions.applyRejectBatch = rejectRequests;

    await adminPage.reload();
    await openGrantRequestsDrawer(adminPage);
    const rejectRows = rejectedFixtures.map(
      (employee) => grantRequestRow(adminPage, employee.name, p.username),
    );
    await expect(rejectRows[0], 'E4 ADMIN 抽屉应出现财务 pending 行').toBeVisible({
      timeout: 20_000,
    });
    await expect(rejectRows[1], 'E4 ADMIN 抽屉应出现运营 pending 行').toBeVisible({
      timeout: 20_000,
    });
    const rejectApproval = await batchDecisionViaUi(adminPage, p, 'reject', {
      employeeNames: rejectedFixtures.map((employee) => employee.name),
      requestIds: ev.rejectedRequestIds,
      note: BATCH_REJECT_NOTE,
      ev,
    });
    expect(rejectApproval.succeeded.length, '批量拒绝成功 2 条').toBe(2);
    await expect(
      adminPage.locator('.ant-message-notice').filter({ hasText: BATCH_SUCCESS }).first(),
      '批量拒绝 toast「成功 2 / 失败 0」应出现',
    ).toBeVisible({ timeout: 15_000 });
    await expect(rejectRows[0], '批量拒绝后 pending 行 1 应消失').toBeHidden({
      timeout: 20_000,
    });
    await expect(rejectRows[1], '批量拒绝后 pending 行 2 应消失').toBeHidden({
      timeout: 20_000,
    });

    for (let index = 0; index < rejectedFixtures.length; index += 1) {
      const requestId = ev.rejectedRequestIds[index];
      const rejectedDb = await dbGrantRequest(requestId);
      expect(rejectedDb?.status, `E4 真 DB 申请 ${requestId} 应为 rejected`).toBe('rejected');
      expect(rejectedDb?.decisionNote, 'E4 真 DB decisionNote').toBe(BATCH_REJECT_NOTE);
      expect(rejectedDb?.decidedBy, 'E4 真 DB decidedBy').toBe(ADMIN_USER);
      expect(rejectedDb?.grantId, 'E4 拒绝不应关联 grant').toBeNull();
      const rejectAudits = await dbAuditRows('employee.grant.request.reject', requestId);
      expect(rejectAudits.length, `E4 真审计 reject ${requestId} 应 1 行`).toBe(1);
      expect(rejectAudits[0].detail?.requestId, 'E4 reject 审计 detail.requestId')
        .toBe(requestId);
      expect(rejectAudits[0].detail?.note, 'E4 reject 审计 detail.note')
        .toBe(BATCH_REJECT_NOTE);
    }
    const rejectedGrants = await dbGrantRowsFor(
      rejectedFixtures.map((employee) => employee.id), p.userId,
    );
    expect(rejectedGrants.length, 'E4 拒绝不应创建 grant').toBe(0);

    await page.reload();
    await openDiscoverDrawer(page);
    const myBlock = page.getByTestId('employee-directory-my-requests');
    await expect(myBlock, 'E4「我的申请」区块应渲染').toBeVisible({ timeout: 15_000 });
    for (const employee of rejectedFixtures) {
      const rejectedMyRow = myBlock.getByTestId('employee-directory-my-request')
        .filter({ hasText: employee.name }).first();
      await expect(rejectedMyRow, `E4 我的申请应出现 ${employee.name} 拒绝记录`)
        .toBeVisible({ timeout: 15_000 });
      await expect(rejectedMyRow.getByTestId('employee-directory-my-request-status'))
        .toContainText(MY_REQUEST_REJECTED);
    }
    ev.dbAssertions.afterBatchReject = {
      requests: await Promise.all(
        ev.rejectedRequestIds.map((id) => dbGrantRequest(id)),
      ),
      grants: rejectedGrants,
      audits: await Promise.all(
        ev.rejectedRequestIds.map((id) => dbAuditRows('employee.grant.request.reject', id)),
      ),
    };
    ev.pageTexts.myRequestsRejected = (await myBlock.innerText()).slice(0, 1600);
    log(ev, 'E4 done: 财务/运营 2 条申请批量拒绝，无 grant，A 申请记录可见 rejected');
  } finally {
    await adminContext.close().catch(() => undefined);
  }

  // ── 证据收尾 ─────────────────────────────────────────────────────────────
  ev.gaps.push(
    '本旅程未启动执行器/LLM：只证明业务用户从真 UI 搜索员工并提交申请、ADMIN 从真 UI '
    + '多选批量批准/拒绝、批准后真 PG 新增 active grant 且 A 刷新工作台可见；不证明批准后的 '
    + '真实 LLM 会话（契约 §5 非目标）。员工/用户/版本为真 API 前置创建（账号导入不在本程）；'
    + 'ADMIN 登录、员工列表页、授权申请抽屉的勾选/批量确认、工作台发现抽屉的搜索/申请动作'
    + '均为真 UI。E4 的 2 条申请用真 API 造前置（避免再走目录翻页），ADMIN 批量拒绝与 A 的'
    + '「我的申请」可见性走真 UI；为满足截图 ≤6 的硬上限，E4 未单独截图，末态见 pageTexts/evidence JSON。',
  );
  ev.pageErrors = [...pageErrors, ...adminPageErrors].map((e) => String(e));
  expect(ev.pageErrors, ev.pageErrors.join('\n')).toEqual([]);
  expect(ev.screenshots.length, '每视口截图 ≤3（双视口合计 ≤6）').toBeLessThanOrEqual(3);
  ev.finishedAt = new Date().toISOString();
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(
    join(SHOT_DIR, `evidence-${slug(testInfo.project.name)}.json`),
    JSON.stringify(ev, null, 2),
  );
});
