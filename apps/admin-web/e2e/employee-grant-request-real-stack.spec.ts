/**
 * 员工授权申请 v1 · 真栈浏览器 L4 旅程（R347 切片 D）。
 * Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis；不启动 LLM/执行器。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium。手工执行：
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *   cd apps/admin-api && npm run build          # dist 需含授权申请读/写面与管理面
 *   cd apps/admin-api && npm run migration:run  # 迁移 222 employee_grant_request
 *   export ACF_ADMIN_USERNAME='acf-grantreq-admin-...'
 *   export ACF_ADMIN_PASSWORD='<一次性临时 ADMIN 口令>'
 *   node artifacts/verification/employee-grant-request-v1/browser/temp-admin.mjs create
 *   cd apps/admin-web && npx playwright test \
 *     -c scripts/playwright.employee-grant-request.config.ts
 *   node artifacts/verification/employee-grant-request-v1/browser/temp-admin.mjs delete
 *
 * ## 旅程（契约 docs/plan/employee-grant-request-v1.md §2.4）
 *   D1 真 API 前置：能力 → 员工 E1/E2 → 草稿版本 → 发布；业务用户 A（无 grant）；
 *      ADMIN 临时账号（run 脚本库外创建）；API + 真 PG 回读（employee/version/user/
 *      admin/grant 基线/员工目录 grantState='none'）。
 *   D2 A 真 UI 登录 → 工作台「我的员工」→「发现员工」→ E1 显示「可申请」→
 *      「申请开通」→ 填理由 → 确认 → 行变「待审批」、toast；截图。
 *   D3 ADMIN 真 UI 登录 → 员工列表页「授权申请 (N)」→ 抽屉 pending 行
 *      A/员工/理由 → 「批准」→ 确认 → toast；截图。
 *   D4 A 刷新工作台 →「我的员工」出现 E1（UI 可见）；真 DB grant active；截图。
 *   D5 拒绝路径：A 对 E2 发起申请（真 API 前置）→ ADMIN 真 UI 拒绝 → A 刷新
 *      「我的申请」看到 rejected、目录回到可重新申请；不单独截图（合计 ≤6）。
 *   双视口 desktop/narrow 各跑一遍；每视口截图 ≤3（合计 ≤6）+ evidence JSON。
 *
 * ## 反假绿（契约 §4）
 *   把 D3 的「抽屉内批准」临时改成 API 直提交（见 `UI-APPROVE-D3` 标记块），
 *   「pending 行批准后应消失（反假绿锚点）/ 批准成功 toast（反假绿锚点）」断言
 *   必须转红；`cp` 逐字还原、sha256 一致后复跑双视口必须全绿。产物见
 *   browser/anti-false-green.json。
 *
 * ## 边界
 *   不启动执行器/LLM：本旅程只证明业务用户从真 UI 发现员工并提交申请、ADMIN
 *   从真 UI 批准/拒绝、批准后真 PG 新增 active grant 且 A 工作台可见；不证明
 *   批准后的真实 LLM 会话（契约 §5 非目标）。员工/用户/版本为真 API 前置创建
 *   （账号导入不在本程）；ADMIN 登录、员工列表页、申请抽屉、工作台发现抽屉与
 *   申请动作均走真 UI。
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect, test, type Page, type Locator, type APIRequestContext,
} from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3115';
const WEB_BASE = process.env.ACF_WEB_BASE ?? 'http://127.0.0.1:5182';
// 本机 dev 库 admin 口令与 .env 历史不一致：口令由进程 env 注入，临时 ADMIN 由
// run 脚本（browser/temp-admin.mjs）在库外一次性创建/删除，不写进仓库。
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD
  ?? process.env.E2E_INITIAL_ADMIN_PASSWORD
  ?? 'admin123';
// D1 业务用户口令：创建时写入，D2/D4 用同一口令登录。
const USER_PASS = process.env.ACF_GRANTREQ_USER_PASSWORD ?? 'GrantReq2@123456';
const APPLY_REASON = 'R347 真栈验收：入职需要开通该员工（browser L4）';

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(E2E_DIR, '..', '..', '..');
const API_DIR = join(REPO_ROOT, 'apps', 'admin-api');
const SHOT_DIR = join(
  REPO_ROOT, 'artifacts', 'verification', 'employee-grant-request-v1', 'browser',
);
const RUN_TAG = process.env.ACF_GRANTREQ_RUN_TAG ??
  `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

// ── 真 UI 文案（workbench.zh.ts / empList.zh.ts）──────────────────────────────
const STATE_NONE = '可申请';
const STATE_PENDING = '待审批';
const REJECTED_TOAST = '授权申请已拒绝';
const MY_REQUEST_REJECTED = '已拒绝';
const APPLY_TOAST = '申请已提交，等待管理员审批';
const ADMIN_TRIGGER = '授权申请';
const APPROVED_TOAST = '授权申请已批准';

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
async function dbQuery<T = Record<string, unknown>>(
  sql: string, values: unknown[] = [],
): Promise<T[]> {
  const client = new PgClient(DB_CONFIG);
  await client.connect();
  try {
    const result = await client.query(sql, values);
    return result.rows as unknown as T[];
  } finally {
    await client.end().catch(() => undefined);
  }
}

interface DbEmployeeRow {
  id: string;
  name: string;
  status: string;
  currentVersionId: string | null;
}
interface DbVersionRow {
  id: string;
  status: string;
  capabilitySet: string[];
}
interface DbUserRow {
  id: number;
  username: string;
  role: string;
  isActive: boolean;
}
interface DbGrantRow {
  id: string;
  employeeId: string;
  userId: number;
  status: string;
  grantedBy: string | null;
  capabilitySubset: unknown;
  expiresAt: Date | string | null;
}
interface DbGrantRequestRow {
  id: string;
  employeeId: string;
  userId: number;
  status: string;
  reason: string | null;
  decisionNote: string | null;
  decidedBy: string | null;
  grantId: string | null;
  requestedAt: Date | string;
  decidedAt: Date | string | null;
}
interface DbAuditRow {
  id: number;
  action: string;
  resourceId: string | null;
  detail: Record<string, unknown> | null;
  userId: number | null;
  username: string | null;
  result: string;
}

async function dbEmployee(employeeId: string): Promise<DbEmployeeRow | null> {
  return (await dbQuery<DbEmployeeRow>(
    `SELECT "id", "name", "status", "current_version_id" AS "currentVersionId"
       FROM "employee" WHERE "id" = $1`,
    [employeeId],
  ))[0] ?? null;
}
async function dbVersion(versionId: string): Promise<DbVersionRow | null> {
  return (await dbQuery<DbVersionRow>(
    `SELECT "id", "status", "capability_set" AS "capabilitySet"
       FROM "employee_version" WHERE "id" = $1`,
    [versionId],
  ))[0] ?? null;
}
async function dbUser(userId: number): Promise<DbUserRow | null> {
  return (await dbQuery<DbUserRow>(
    `SELECT "id", "username", "role", "isActive" FROM "users" WHERE "id" = $1`,
    [userId],
  ))[0] ?? null;
}
async function dbUserByUsername(username: string): Promise<DbUserRow | null> {
  return (await dbQuery<DbUserRow>(
    `SELECT "id", "username", "role", "isActive" FROM "users" WHERE "username" = $1`,
    [username],
  ))[0] ?? null;
}
async function dbGrantRows(employeeId: string, userId: number): Promise<DbGrantRow[]> {
  return dbQuery<DbGrantRow>(
    `SELECT "id", "employee_id" AS "employeeId", "user_id" AS "userId", "status",
            "granted_by" AS "grantedBy", "capability_subset" AS "capabilitySubset",
            "expiry_at" AS "expiresAt"
       FROM "employee_grant"
      WHERE "employee_id" = $1 AND "user_id" = $2
      ORDER BY "granted_at" ASC, "id" ASC`,
    [employeeId, userId],
  );
}
async function dbGrantRequest(requestId: string): Promise<DbGrantRequestRow | null> {
  return (await dbQuery<DbGrantRequestRow>(
    `SELECT "id", "employee_id" AS "employeeId", "user_id" AS "userId", "status",
            "reason", "decision_note" AS "decisionNote", "decided_by" AS "decidedBy",
            "grant_id" AS "grantId", "requested_at" AS "requestedAt",
            "decided_at" AS "decidedAt"
       FROM "employee_grant_request" WHERE "id" = $1`,
    [requestId],
  ))[0] ?? null;
}
async function dbAuditRows(action: string, resourceId: string): Promise<DbAuditRow[]> {
  return dbQuery<DbAuditRow>(
    `SELECT "id", "action", "resourceId", "detail", "userId", "username", "result"
       FROM "audit_logs"
      WHERE "action" = $1 AND "resourceId" = $2
      ORDER BY "id" ASC`,
    [action, resourceId],
  );
}

// ── 证据 ────────────────────────────────────────────────────────────────────
interface GrantRequestResponseDto {
  id: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedAt?: string;
  grantId?: string;
  decidedAt?: string;
}
interface DirectoryItemDto {
  employeeId: string;
  name: string;
  title: string | null;
  grantState: 'granted' | 'pending' | 'none';
  pendingRequestId: string | null;
}
interface DirectoryListDto {
  data: DirectoryItemDto[];
  total: number;
  page: number;
  pageSize: number;
}
interface MyRequestDto {
  id: string;
  employeeName: string;
  status: 'pending' | 'approved' | 'rejected';
  reason: string | null;
  decisionNote: string | null;
}
interface MyRequestListDto {
  data: MyRequestDto[];
  total: number;
}
interface Evidence {
  startedAt: string;
  finishedAt?: string;
  project: string;
  runTag: string;
  level: 'L4-browser-real-stack';
  steps: string[];
  apiAssertions: Record<string, unknown>;
  dbAssertions: Record<string, unknown>;
  employeeId: string;
  employeeName: string;
  versionId: string;
  employee2Id: string;
  employee2Name: string;
  version2Id: string;
  capabilityKey: string;
  username: string;
  userId: number;
  adminUsername: string;
  adminUserId: number | null;
  baselinePending: number;
  requestId: string;
  grantedId: string;
  pageTexts: Record<string, string>;
  gaps: string[];
  screenshots: string[];
  pageErrors: string[];
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[employee-grant-request-v1] ${msg}`);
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
  const data = await unwrap<{ pending: number }>(resp);
  return data.pending;
}
async function directoryItem(
  request: APIRequestContext, token: string, employeeId: string,
): Promise<DirectoryItemDto | null> {
  for (let page = 1; page <= 10; page += 1) {
    const resp = await request.get(
      `${API_BASE}/api/employee-desk/directory?page=${page}&pageSize=100`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(resp.status(), `directory page ${page}: ${await resp.text().catch(() => '')}`)
      .toBe(200);
    const list = await unwrap<DirectoryListDto>(resp);
    const found = list.data.find((row) => row.employeeId === employeeId);
    if (found) return found;
    if (!list.data.length || page * list.pageSize >= list.total) break;
  }
  return null;
}
async function myRequests(request: APIRequestContext, token: string): Promise<MyRequestListDto> {
  const resp = await request.get(`${API_BASE}/api/employee-desk/access-requests?page=1&pageSize=20`, {
    headers: { Authorization: `Bearer ${token}` },
  });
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
  await expect(page.getByTestId('employee-directory-drawer'), '发现员工抽屉应打开')
    .toBeVisible({ timeout: 15_000 });
  // antd Drawer 有滑入动画：等动画结束再操作/截图。
  await page.waitForTimeout(500);
}
function directoryRow(page: Page, employeeName: string): Locator {
  return page.getByTestId('employee-directory-row')
    .filter({ hasText: employeeName }).first();
}
/** 目录默认 20/页且 dev 库已有历史员工：反复「加载更多」直到目标行出现。 */
async function ensureDirectoryRow(page: Page, employeeName: string): Promise<Locator> {
  // 申请成功会触发 loadFirstPage()：先等加载态结束，避免在旧 DOM/加载中误判「没有更多」。
  await expect(page.getByTestId('employee-directory-loading'))
    .toBeHidden({ timeout: 15_000 }).catch(() => undefined);
  const row = directoryRow(page, employeeName);
  const loadMore = page.getByTestId('employee-directory-load-more');
  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (await row.count()) {
      if (await row.isVisible().catch(() => false)) return row;
    }
    if (!(await loadMore.isVisible().catch(() => false))) break;
    const next = page.waitForResponse(
      (r) => r.url().includes('/api/employee-desk/directory') && r.status() === 200,
      { timeout: 15_000 },
    );
    await loadMore.click();
    await next.catch(() => undefined);
    await page.waitForTimeout(150);
  }
  await expect(row, `发现员工抽屉应包含 ${employeeName}`).toBeVisible({ timeout: 20_000 });
  return row;
}
async function applyViaDirectory(
  page: Page, p: Provisioned, employeeId: string, employeeName: string, ev: Evidence,
): Promise<GrantRequestResponseDto> {
  const row = await ensureDirectoryRow(page, employeeName);
  await expect(row, `发现员工抽屉应包含 ${employeeName}`).toBeVisible({ timeout: 20_000 });
  const status = row.getByTestId('employee-directory-status');
  await expect(status, '申请前目录行状态应为可申请')
    .toHaveAttribute('data-grant-state', 'none');
  await expect(status).toContainText(STATE_NONE);
  const apply = row.getByTestId('employee-directory-apply');
  await expect(apply, '可申请行应有「申请开通」按钮').toBeVisible({ timeout: 10_000 });
  await apply.click();

  const reason = page.getByTestId('employee-directory-reason');
  await expect(reason, '申请理由输入框应出现').toBeVisible({ timeout: 10_000 });
  await reason.fill(APPLY_REASON);
  const postRequest = page.waitForResponse(
    (r) => r.url().includes(`/api/employee-desk/${employeeId}/access-requests`)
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
  ev.apiAssertions.apply = { employeeId, status: resp.status(), request: posted, response: body };
  // toast 3s 后消失：在重新「加载更多」前先断言，避免被目录翻页耗时吞掉。
  const toast = page.locator('.ant-message-notice').filter({ hasText: APPLY_TOAST }).first();
  await expect(toast, '申请成功 toast 应出现').toBeVisible({ timeout: 15_000 });
  // 成功回调会 loadFirstPage() 重置到第 1 页；目标行可能不在前 20，重新加载更多后再断言。
  const rowAfter = await ensureDirectoryRow(page, employeeName);
  const statusAfter = rowAfter.getByTestId('employee-directory-status');
  await expect(statusAfter, '申请成功后行状态应变「待审批」')
    .toHaveAttribute('data-grant-state', 'pending', { timeout: 15_000 });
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
  await expect(page.getByTestId('employee-grant-requests-drawer'), '授权申请抽屉应打开')
    .toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);
}
function grantRequestRow(page: Page, employeeName: string, username: string): Locator {
  return page.getByTestId('grant-request-row')
    .filter({ hasText: employeeName })
    .filter({ hasText: username })
    .first();
}
async function clickDecisionConfirm(modal: Locator, label: string) {
  const byTestId = modal.getByTestId('grant-request-confirm-ok');
  if (await byTestId.count()) {
    await byTestId.first().click();
    return;
  }
  // antd Modal.confirm 的主按钮带 .ant-btn-primary；中文双字按钮的 accessible name
  // 会被 antd 插空格（“批 准”），按 label 精确匹配不稳定，优先点主按钮。
  const primary = modal.locator('.ant-btn-primary');
  if (await primary.count()) {
    await primary.first().click();
    return;
  }
  await modal.getByRole('button', { name: label }).click();
}
/** D3 正常路径：抽屉 pending 行 →「批准」→ 确认（反假绿时被整体替换）。 */
async function approveRequestViaUi(
  page: Page, p: Provisioned, ev: Evidence,
): Promise<GrantRequestResponseDto> {
  const row = grantRequestRow(page, p.employeeName, p.username);
  await expect(row, 'ADMIN 抽屉应出现 A 对 E1 的 pending 行').toBeVisible({ timeout: 20_000 });
  await expect(row).toHaveAttribute('data-status', 'pending');
  await expect(row.getByTestId('grant-request-employee')).toContainText(p.employeeName);
  await expect(row.getByTestId('grant-request-applicant')).toContainText(p.username);
  await expect(row.getByTestId('grant-request-reason')).toContainText(APPLY_REASON);
  const approve = row.locator('[data-testid^="grant-request-approve"]').first();
  await expect(approve, 'pending 行应有「批准」按钮').toBeVisible({ timeout: 10_000 });
  await approve.click();
  // 确认框由 utils/modal 的命令式 Modal.confirm 渲染：测试锚点 div 在 content 内，
  // 「批准」footer 按钮则在 .ant-modal 根节点，故按可见 modal 根定位。
  const modal = page.locator('.ant-modal:visible')
    .filter({ has: page.getByTestId('grant-request-decision-modal') }).first();
  await expect(modal, '批准确认弹窗应打开').toBeVisible({ timeout: 15_000 });
  await modal.getByTestId('grant-request-note').fill('R347 真栈验收：批准开通');
  const postApprove = page.waitForResponse(
    (r) => r.url().includes(`/api/employee-grant-requests/${p.requestId}/approve`)
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await clickDecisionConfirm(modal, '批准');
  const resp = await postApprove;
  expect([200, 201], `UI 批准应成功：${await resp.text().catch(() => '')}`)
    .toContain(resp.status());
  const body = await unwrap<GrantRequestResponseDto>(resp);
  expect(body.status, '批准响应 status').toBe('approved');
  expect(body.grantId, '批准响应应带 grantId').toBeTruthy();
  ev.apiAssertions.approve = { status: resp.status(), response: body };
  return body;
}
/** 反假绿变异锚点：正常路径绝不调用这个函数。 */
export async function apiApproveDirect(
  request: APIRequestContext,
  p: Provisioned,
  ev: Evidence,
): Promise<GrantRequestResponseDto> {
  const resp = await request.post(
    `${API_BASE}/api/employee-grant-requests/${p.requestId}/approve`,
    {
      headers: { Authorization: `Bearer ${p.adminToken}` },
      data: { note: 'R347 anti-false-green mutant' },
    },
  );
  expect([200, 201], `mutant approve: ${await resp.text().catch(() => '')}`)
    .toContain(resp.status());
  log(ev, 'ANTI-FALSE-GREEN MUTANT: D3 直提交 API，绕过抽屉「批准」与列表刷新');
  return unwrap<GrantRequestResponseDto>(resp);
}
interface Provisioned {
  employeeId: string;
  employeeName: string;
  versionId: string;
  employee2Id: string;
  employee2Name: string;
  version2Id: string;
  capabilityKey: string;
  username: string;
  userId: number;
  adminToken: string;
  adminUserId: number | null;
  userToken: string;
  baselinePending: number;
  requestId: string;
}

/** D1：真 API 前置（能力 → 员工 → 草稿版本 → 发布 → 业务用户 A + 临时 ADMIN）。 */
async function provisionAsAdmin(
  request: APIRequestContext, ev: Evidence, suffix: string,
): Promise<Provisioned> {
  const admin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
  const hdr = { Authorization: `Bearer ${admin.accessToken}` };
  const label = slug(ev.project);
  const prefix = `greq-${label}-${suffix}`;
  const employeeName = `${prefix}-emp`;
  const username = `${prefix}-user`;
  const capabilityKey = `grantreq.${label}.${suffix}`;

  // 1) 能力：发布版本的能力集非空且 key 真实存在。
  const capResp = await request.post(`${API_BASE}/api/capabilities`, {
    headers: hdr,
    data: {
      key: capabilityKey,
      kind: 'skill',
      label: '授权申请验收只读能力',
      visibility: 'global',
      manifest: { name: capabilityKey, description: 'R347 真栈验收能力' },
    },
  });
  expect(capResp.status(), `create capability: ${await capResp.text().catch(() => '')}`)
    .toBe(201);

  // 2) 员工。
  const empResp = await request.post(`${API_BASE}/api/employees`, {
    headers: hdr,
    data: { name: employeeName, title: '授权申请验收工位' },
  });
  expect(empResp.status(), `create employee: ${await empResp.text().catch(() => '')}`).toBe(201);
  const employee = await unwrap<{ id: string }>(empResp);
  log(ev, `employee ready: ${employee.id} (${employeeName})`);

  // 3) 草稿版本 + 发布（工作台员工目录要求员工 published 且 currentVersion published）。
  const draftResp = await request.post(`${API_BASE}/api/employees/${employee.id}/versions`, {
    headers: hdr,
    data: {
      personaPrompt: '[r347] 你是授权申请验收员工，只做只读能力演示。',
      capabilitySet: [capabilityKey],
      changelog: 'R347 授权申请真栈验收初版',
    },
  });
  expect(draftResp.status(), `create draft: ${await draftResp.text().catch(() => '')}`).toBe(201);
  const draft = await unwrap<{ id: string }>(draftResp);
  const pubResp = await request.post(
    `${API_BASE}/api/employees/${employee.id}/versions/${draft.id}/publish`,
    { headers: hdr, data: { changelog: 'R347 授权申请真栈验收发布' } },
  );
  expect(pubResp.status(), `publish: ${await pubResp.text().catch(() => '')}`).toBe(201);
  const published = await unwrap<{ id: string; status: string }>(pubResp);
  expect(published.status).toBe('published');
  log(ev, `version published: ${published.id}`);

  // 2b) 第二员工 E2：仅用于 D5 拒绝路径（复用同一能力 key，避免多造能力）。
  const employee2Name = `${prefix}-emp2`;
  const emp2Resp = await request.post(`${API_BASE}/api/employees`, {
    headers: hdr,
    data: { name: employee2Name, title: '授权申请验收工位二' },
  });
  expect(emp2Resp.status(), `create employee2: ${await emp2Resp.text().catch(() => '')}`).toBe(201);
  const employee2 = await unwrap<{ id: string }>(emp2Resp);
  const draft2Resp = await request.post(`${API_BASE}/api/employees/${employee2.id}/versions`, {
    headers: hdr,
    data: {
      personaPrompt: '[r347] 你是授权申请验收员工二，只做只读能力演示。',
      capabilitySet: [capabilityKey],
      changelog: 'R347 授权申请真栈验收初版二',
    },
  });
  expect(draft2Resp.status(), `create draft2: ${await draft2Resp.text().catch(() => '')}`).toBe(201);
  const draft2 = await unwrap<{ id: string }>(draft2Resp);
  const pub2Resp = await request.post(
    `${API_BASE}/api/employees/${employee2.id}/versions/${draft2.id}/publish`,
    { headers: hdr, data: { changelog: 'R347 授权申请真栈验收发布二' } },
  );
  expect(pub2Resp.status(), `publish2: ${await pub2Resp.text().catch(() => '')}`).toBe(201);
  const published2 = await unwrap<{ id: string; status: string }>(pub2Resp);
  expect(published2.status).toBe('published');
  log(ev, `employee2/version2 ready: ${employee2.id} / ${published2.id}`);

  // 4) 业务用户 A（无 grant，D2 才能看到「可申请」）。
  const userResp = await request.post(`${API_BASE}/api/users`, {
    headers: hdr,
    data: {
      username,
      email: `${username}@autoflow.local`,
      password: USER_PASS,
      role: 'user',
    },
  });
  expect(userResp.status(), `create user ${username}: ${await userResp.text().catch(() => '')}`)
    .toBe(201);
  const user = await unwrap<{ id: number }>(userResp);
  log(ev, `user ready: ${username} (id=${user.id})`);

  const targetLogin = await apiLogin(request, username, USER_PASS);
  const baselinePending = await adminSummary(request, admin.accessToken);

  return {
    employeeId: employee.id,
    employeeName,
    versionId: published.id,
    employee2Id: employee2.id,
    employee2Name,
    version2Id: published2.id,
    capabilityKey,
    username,
    userId: user.id,
    adminToken: admin.accessToken,
    adminUserId: admin.user?.id ?? null,
    userToken: targetLogin.accessToken,
    baselinePending,
    requestId: '',
  };
}

test('员工授权申请 v1 真栈 L4：A UI 申请 → ADMIN UI 批准 → A 工作台可见 / 拒绝路径', async (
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
    employeeId: '',
    employeeName: '',
    versionId: '',
    employee2Id: '',
    employee2Name: '',
    version2Id: '',
    capabilityKey: '',
    username: '',
    userId: 0,
    adminUsername: ADMIN_USER,
    adminUserId: null,
    baselinePending: 0,
    requestId: '',
    grantedId: '',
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

  // ── D1 前置：真 API 就位 + 真 PG 回读 ─────────────────────────────────────
  const p = await provisionAsAdmin(request, ev, ev.runTag);
  ev.employeeId = p.employeeId;
  ev.employeeName = p.employeeName;
  ev.versionId = p.versionId;
  ev.employee2Id = p.employee2Id;
  ev.employee2Name = p.employee2Name;
  ev.version2Id = p.version2Id;
  ev.capabilityKey = p.capabilityKey;
  ev.username = p.username;
  ev.userId = p.userId;
  ev.baselinePending = p.baselinePending;

  const employeeDb = await dbEmployee(p.employeeId);
  const versionDb = await dbVersion(p.versionId);
  expect(employeeDb?.status, '真 PG 员工应为 published').toBe('published');
  expect(employeeDb?.currentVersionId, '真 PG 员工 currentVersion 应为发布版本')
    .toBe(p.versionId);
  expect(versionDb?.status, '真 PG 当前版本应为 published').toBe('published');
  expect(versionDb?.capabilitySet, '版本能力集含验收能力').toContain(p.capabilityKey);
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
  const employee2Db = await dbEmployee(p.employee2Id);
  const version2Db = await dbVersion(p.version2Id);
  expect(employee2Db?.status, 'D1 E2 应为 published').toBe('published');
  expect(version2Db?.status, 'D1 E2 当前版本应为 published').toBe('published');
  const grantBefore = await dbGrantRows(p.employeeId, p.userId);
  expect(grantBefore.length, 'D1 A 不应有 grant').toBe(0);
  const grant2Before = await dbGrantRows(p.employee2Id, p.userId);
  expect(grant2Before.length, 'D1 A 对 E2 不应有 grant').toBe(0);
  const dirBefore = await directoryItem(request, p.userToken, p.employeeId);
  expect(dirBefore?.grantState, 'D1 目录 grantState 应为 none').toBe('none');
  expect(dirBefore?.pendingRequestId, 'D1 目录 pendingRequestId 应为 null').toBeNull();
  ev.dbAssertions.afterProvision = {
    employee: employeeDb,
    version: versionDb,
    employee2: employee2Db,
    version2: version2Db,
    user: userDb,
    admin: adminDb,
    grants: [...grantBefore, ...grant2Before],
  };
  ev.apiAssertions.provision = {
    employeeId: p.employeeId,
    employeeName: p.employeeName,
    versionId: p.versionId,
    employee2Id: p.employee2Id,
    employee2Name: p.employee2Name,
    version2Id: p.version2Id,
    capabilityKey: p.capabilityKey,
    username: p.username,
    userId: p.userId,
    baselinePending: p.baselinePending,
  };
  log(ev, `D1 ready: employee=${p.employeeId}, user=${p.userId}, `
    + `baselinePending=${p.baselinePending}`);

  // ── D2 A 真 UI：登录 → 工作台 → 发现员工 → 申请 E1 ─────────────────────────
  await browserLogin(page, p.username, USER_PASS);
  await page.goto('/workbench');
  // 申请前再取一次基线：dev 库是共享真实库，避免沿用更早时间点的全局 pending 数。
  p.baselinePending = await adminSummary(request, p.adminToken);
  ev.baselinePending = p.baselinePending;
  await openDiscoverDrawer(page);
  const e1Row = await ensureDirectoryRow(page, p.employeeName);
  await expect(e1Row, '发现员工抽屉应出现 E1').toBeVisible({ timeout: 20_000 });
  await expect(e1Row.getByTestId('employee-directory-status'), 'E1 初始应为可申请')
    .toHaveAttribute('data-grant-state', 'none');
  const applied = await applyViaDirectory(page, p, p.employeeId, p.employeeName, ev);
  p.requestId = applied.id;
  ev.requestId = applied.id;
  const pendingDb = await dbGrantRequest(applied.id);
  expect(pendingDb?.status, 'D2 真 DB 申请应为 pending').toBe('pending');
  expect(pendingDb?.reason, 'D2 真 DB reason 逐字一致').toBe(APPLY_REASON);
  expect(pendingDb?.decidedAt, 'pending 不应有 decidedAt').toBeNull();
  expect(pendingDb?.decidedBy, 'pending 不应有 decidedBy').toBeNull();
  expect(pendingDb?.grantId, 'pending 不应有 grantId').toBeNull();
  const createAudits = await dbAuditRows('employee.grant.request.create', applied.id);
  expect(createAudits.length, 'D2 真审计 create 应 1 行').toBe(1);
  const createDetail = createAudits[0].detail ?? {};
  expect(createDetail.employeeId, 'create 审计 detail.employeeId').toBe(p.employeeId);
  expect(createDetail.userId, 'create 审计 detail.userId').toBe(p.userId);
  expect(createDetail.reason, 'create 审计 detail.reason').toBe(APPLY_REASON);
  expect(createAudits[0].username, 'create 审计 actor 应为 A').toBe(p.username);
  const dirE1 = await directoryItem(request, p.userToken, p.employeeId);
  expect(dirE1?.grantState, 'D2 目录 E1 grantState 应为 pending').toBe('pending');
  expect(dirE1?.pendingRequestId, 'D2 目录 pendingRequestId 应为申请 id').toBe(applied.id);
  const myApplied = await myRequests(request, p.userToken);
  expect(myApplied.data.some((row) => row.id === applied.id && row.status === 'pending'),
    'D2 我的申请应包含 pending 行').toBe(true);
  ev.dbAssertions.afterApply = { request: pendingDb, audit: createAudits, directory: dirE1 };
  ev.pageTexts.directoryPending = (await page.getByTestId('employee-directory-drawer')
    .innerText()).slice(0, 1600);
  await (await ensureDirectoryRow(page, p.employeeName)).scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot(page, ev, '1-directory-pending');
  log(ev, 'D2 done: A 从发现员工提交申请，行变待审批 + toast');

  // ── D3 ADMIN 真 UI：员工列表页 → 授权申请 (N) → pending 行 → 批准 ──────────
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
    const adminRow = grantRequestRow(adminPage, p.employeeName, p.username);
    await expect(adminRow, 'ADMIN 抽屉应出现 pending 行').toBeVisible({ timeout: 20_000 });
    await expect(adminRow).toHaveAttribute('data-status', 'pending');
    await expect(adminRow.getByTestId('grant-request-employee')).toContainText(p.employeeName);
    await expect(adminRow.getByTestId('grant-request-applicant')).toContainText(p.username);
    await expect(adminRow.getByTestId('grant-request-reason')).toContainText(APPLY_REASON);
    ev.pageTexts.adminPending = (await adminPage.getByTestId('employee-grant-requests-drawer')
      .innerText()).slice(0, 1600);
    await shot(adminPage, ev, '2-admin-pending');
    log(ev, 'D3a done: ADMIN 抽屉 pending 行 A/E1/理由可见');

    const summaryAfterApply = await adminSummary(request, p.adminToken);
    expect(summaryAfterApply, 'A 申请后 summary.pending 至少 +1')
      .toBeGreaterThanOrEqual(p.baselinePending + 1);

    // ── UI-APPROVE-D3-BEGIN ──
    const approval = await approveRequestViaUi(adminPage, p, ev);
    // ── UI-APPROVE-D3-END ──
    expect(approval.status, '批准响应 approved').toBe('approved');
    expect(approval.grantId, '批准响应 grantId 非空').toBeTruthy();

    // 反假绿核心断言：只有抽屉内批准成功才关弹窗、pending 行消失并刷新 summary。
    await expect(adminPage.locator('.ant-message-notice').filter({ hasText: APPROVED_TOAST }).first(),
      '批准成功 toast 应出现（反假绿锚点）').toBeVisible({ timeout: 15_000 });
    await expect(adminPage.getByTestId('grant-request-decision-modal'),
      '批准弹窗确认后应关闭').toBeHidden({ timeout: 15_000 });
    await expect(adminRow, 'pending 行批准后应消失（反假绿锚点）')
      .toBeHidden({ timeout: 20_000 });
    const summaryAfterApprove = await adminSummary(request, p.adminToken);
    expect(summaryAfterApprove, '批准后 summary.pending 应 -1')
      .toBe(summaryAfterApply - 1);
    await expect(trigger, '批准后角标应刷新为基线（反假绿锚点）')
      .toContainText(`授权申请 (${summaryAfterApprove})`, { timeout: 15_000 });

    const approvedDb = await dbGrantRequest(ev.requestId);
    expect(approvedDb?.status, 'D3 真 DB 申请应为 approved').toBe('approved');
    expect(approvedDb?.decidedBy, 'D3 decidedBy 应为临时 ADMIN').toBe(ADMIN_USER);
    expect(approvedDb?.grantId, 'D3 申请 grantId 与响应一致').toBe(approval.grantId);
    const grantsAfterApprove = await dbGrantRows(p.employeeId, p.userId);
    expect(grantsAfterApprove.length, 'D3 真 DB 应新增 1 条 grant').toBe(1);
    expect(grantsAfterApprove[0].status, 'D3 真 DB grant 应 active').toBe('active');
    expect(grantsAfterApprove[0].id, 'D3 grant id 与申请关联').toBe(approval.grantId);
    expect(grantsAfterApprove[0].grantedBy, 'D3 grant grantedBy 应为临时 ADMIN')
      .toBe(ADMIN_USER);
    expect(grantsAfterApprove[0].expiresAt, 'D3 默认 grant 不过期').toBeNull();
    ev.grantedId = grantsAfterApprove[0].id;
    const approveAudits = await dbAuditRows('employee.grant.request.approve', ev.requestId);
    expect(approveAudits.length, 'D3 真审计 approve 应 1 行').toBe(1);
    const approveDetail = approveAudits[0].detail ?? {};
    expect(approveDetail.requestId, 'approve 审计 detail.requestId').toBe(ev.requestId);
    expect(approveDetail.employeeId, 'approve 审计 detail.employeeId').toBe(p.employeeId);
    expect(approveDetail.userId, 'approve 审计 detail.userId').toBe(p.userId);
    expect(approveDetail.grantId, 'approve 审计 detail.grantId').toBe(approval.grantId);
    expect(approveDetail.note, 'approve 审计 detail.note 为批准弹窗 note')
      .toBe('R347 真栈验收：批准开通');
    ev.dbAssertions.afterApprove = {
      request: approvedDb,
      grants: grantsAfterApprove,
      audit: approveAudits,
    };
    const dirE1Granted = await directoryItem(request, p.userToken, p.employeeId);
    expect(dirE1Granted?.grantState, 'D3 批准后目录 E1 应为 granted').toBe('granted');
    log(ev, `D3 done: approve=${approval.status}, grant=${approval.grantId}, audit=1`);

    // ── D4 A 刷新工作台 → 我的员工出现 E1；真 DB grant active ────────────────
    await page.reload();
    await openWorkbenchRailIfNeeded(page);
    const workbenchSection = page.getByTestId('workbench-employees');
    await expect(workbenchSection, 'D4 A 刷新后「我的员工」区应渲染').toBeVisible({
      timeout: 20_000,
    });
    const employeeRow = workbenchSection.getByTestId('workbench-rail-employee')
      .filter({ hasText: p.employeeName }).first();
    await expect(employeeRow, 'D4「我的员工」应出现已获批的 E1').toBeVisible({
      timeout: 20_000,
    });
    const deskResp = await request.get(`${API_BASE}/api/employee-desk?page=1&pageSize=100`, {
      headers: { Authorization: `Bearer ${p.userToken}` },
    });
    expect(deskResp.status(), `D4 desk: ${await deskResp.text().catch(() => '')}`).toBe(200);
    const desk = await unwrap<{ data: Array<{ employeeId: string; grant: { id: string } }> }>(deskResp);
    const deskItem = desk.data.find((row) => row.employeeId === p.employeeId);
    expect(deskItem?.grant.id, 'D4 API 工位列表应含 E1 且 grant id 正确').toBe(approval.grantId);
    const grantDb = await dbGrantRows(p.employeeId, p.userId);
    expect(grantDb.length, 'D4 真 DB grant 行数 1').toBe(1);
    expect(grantDb[0].status, 'D4 真 DB grant active').toBe('active');
    expect(grantDb[0].id, 'D4 真 DB grant id').toBe(approval.grantId);
    ev.pageTexts.workbenchGranted = (await workbenchSection.innerText()).slice(0, 1200);
    await shot(page, ev, '3-workbench-granted');
    log(ev, 'D4 done: A 刷新工作台可见 E1，真 DB grant active');

    // ── D5 拒绝路径（契约 §4）：A 的第二次申请用真 API 造前置，ADMIN 真 UI 拒绝，
    // A 刷新后「我的申请」看到 rejected、目录回到可重新申请。──
    const apply2Resp = await request.post(
      `${API_BASE}/api/employee-desk/${p.employee2Id}/access-requests`,
      { headers: { Authorization: `Bearer ${p.userToken}` }, data: { reason: APPLY_REASON } },
    );
    expect(apply2Resp.status(), `D5 申请 E2: ${await apply2Resp.text().catch(() => '')}`).toBe(201);
    const applied2 = await unwrap<GrantRequestResponseDto>(apply2Resp);
    expect(applied2.status, 'D5 E2 申请应为 pending').toBe('pending');
    ev.apiAssertions.apply2 = { status: apply2Resp.status(), response: applied2 };

    await adminPage.reload();
    await openGrantRequestsDrawer(adminPage);
    const rejectRow = grantRequestRow(adminPage, p.employee2Name, p.username);
    await expect(rejectRow, 'D5 ADMIN 抽屉应出现 E2 pending 行').toBeVisible({ timeout: 20_000 });
    await expect(rejectRow).toHaveAttribute('data-status', 'pending');
    await rejectRow.locator('[data-testid^="grant-request-reject"]').first().click();
    const rejectModal = adminPage.locator('.ant-modal:visible')
      .filter({ has: adminPage.getByTestId('grant-request-decision-modal') }).first();
    await expect(rejectModal, 'D5 拒绝确认弹窗应打开').toBeVisible({ timeout: 15_000 });
    await rejectModal.getByTestId('grant-request-note').fill('R347 真栈验收：本轮不开放');
    const postReject = adminPage.waitForResponse(
      (r) => r.url().includes(`/api/employee-grant-requests/${applied2.id}/reject`)
        && r.request().method() === 'POST',
      { timeout: 30_000 },
    );
    await clickDecisionConfirm(rejectModal, '拒绝');
    const rejectResp = await postReject;
    expect([200, 201], `D5 UI 拒绝应成功：${await rejectResp.text().catch(() => '')}`)
      .toContain(rejectResp.status());
    const rejectBody = await unwrap<GrantRequestResponseDto>(rejectResp);
    expect(rejectBody.status, 'D5 拒绝响应 status').toBe('rejected');
    await expect(adminPage.locator('.ant-message-notice').filter({ hasText: REJECTED_TOAST }).first(),
      'D5 拒绝成功 toast').toBeVisible({ timeout: 15_000 });
    await expect(rejectRow, 'D5 拒绝后 pending 行应消失').toBeHidden({ timeout: 20_000 });

    const rejectedDb = await dbGrantRequest(applied2.id);
    expect(rejectedDb?.status, 'D5 真 DB 申请应为 rejected').toBe('rejected');
    expect(rejectedDb?.decisionNote, 'D5 真 DB decisionNote').toBe('R347 真栈验收：本轮不开放');
    expect(rejectedDb?.decidedBy, 'D5 真 DB decidedBy').toBe(ADMIN_USER);
    expect(rejectedDb?.grantId, 'D5 拒绝不应关联 grant').toBeNull();
    const grants2 = await dbGrantRows(p.employee2Id, p.userId);
    expect(grants2.length, 'D5 拒绝不应创建 grant').toBe(0);
    const rejectAudits = await dbAuditRows('employee.grant.request.reject', applied2.id);
    expect(rejectAudits.length, 'D5 真审计 reject 应 1 行').toBe(1);
    expect(rejectAudits[0].detail?.requestId, 'D5 reject 审计 detail.requestId')
      .toBe(applied2.id);
    expect(rejectAudits[0].detail?.note, 'D5 reject 审计 detail.note')
      .toBe('R347 真栈验收：本轮不开放');
    ev.dbAssertions.afterReject = { request: rejectedDb, grants: grants2, audit: rejectAudits };

    await page.reload();
    await openDiscoverDrawer(page);
    const myBlock = page.getByTestId('employee-directory-my-requests');
    await expect(myBlock, 'D5「我的申请」区块应渲染').toBeVisible({ timeout: 15_000 });
    const rejectedMyRow = myBlock.getByTestId('employee-directory-my-request')
      .filter({ hasText: p.employee2Name }).first();
    await expect(rejectedMyRow, 'D5 我的申请应出现 E2 拒绝记录').toBeVisible({ timeout: 15_000 });
    await expect(rejectedMyRow.getByTestId('employee-directory-my-request-status'))
      .toContainText(MY_REQUEST_REJECTED);
    const dirE2 = await directoryItem(request, p.userToken, p.employee2Id);
    expect(dirE2?.grantState, 'D5 拒绝后 E2 目录应回到 none').toBe('none');
    const e2Row = await ensureDirectoryRow(page, p.employee2Name);
    await expect(e2Row.getByTestId('employee-directory-status'),
      'D5 UI 目录 E2 应显示可申请').toHaveAttribute('data-grant-state', 'none', {
      timeout: 15_000,
    });
    await expect(e2Row.getByTestId('employee-directory-apply'),
      'D5 UI 目录 E2 应可重新申请').toBeVisible({ timeout: 10_000 });
    ev.pageTexts.myRequestsRejected = (await myBlock.innerText()).slice(0, 1200);
    log(ev, 'D5 done: E2 rejected，无 grant，A 可重新申请（UI）');

  } finally {
    await adminContext.close().catch(() => undefined);
  }

  // ── 证据收尾 ─────────────────────────────────────────────────────────────
  ev.gaps.push(
    '本旅程未启动执行器/LLM：只证明业务用户从真 UI 发现员工并提交申请、ADMIN 从真 UI '
    + '批准、批准后真 PG 新增 active grant 且 A 刷新工作台可见；不证明批准后的真实 '
    + 'LLM 会话（契约 §5 非目标）。员工/用户/版本为真 API 前置创建（账号导入不在本程）；'
    + 'ADMIN 登录、员工列表页、授权申请抽屉、工作台发现抽屉、申请/批准动作均为真 UI。'
    + 'D5 拒绝路径的第二次申请用真 API 造前置（避免再走目录翻页），ADMIN 拒绝与 A 的 '
    + '「我的申请」可见性走真 UI；为满足截图 ≤6 的硬上限，D5 未单独截图，末态见 '
    + 'pageTexts/evidence JSON。',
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
