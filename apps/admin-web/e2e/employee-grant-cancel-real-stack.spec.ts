/**
 * 员工授权申请撤销 v1 · 真栈浏览器 L4 旅程（R354 切片 D）。
 * Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis；不启动 LLM/执行器。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium。手工执行：
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *   cd apps/admin-api && npm run build          # dist 需含 cancel 路由与迁移 224
 *   cd apps/admin-api && npm run migration:run  # 迁移 224 employee_grant_request cancelled
 *   export ACF_ADMIN_USERNAME='acf-grantcancel-admin-...'
 *   export ACF_ADMIN_PASSWORD='<一次性临时 ADMIN 口令>'
 *   node artifacts/verification/employee-grant-cancel-v1/browser/temp-admin.mjs create
 *   cd apps/admin-web && npx playwright test \
 *     -c scripts/playwright.employee-grant-cancel.config.ts
 *   node artifacts/verification/employee-grant-cancel-v1/browser/temp-admin.mjs delete
 *
 * ## 旅程（契约 docs/plan/employee-grant-cancel-v1.md §2.4）
 *   D1 真 API 前置：能力 → 员工 E1 → 草稿版本 → 发布；业务用户 A（无 grant）；
 *      ADMIN 临时账号（run 脚本库外创建）；API + 真 PG 回读（employee/version/user/
 *      admin/grant 基线/员工目录 grantState='none'）。
 *   D2 A 真 UI 登录 → 工作台「发现员工」→ E1「可申请」→「申请开通」→ 填理由 →
 *      确认 → 行变「待审批」、toast；随后打开「我的申请」看到 pending 行 + 撤回按钮。
 *   D3 A 在「我的申请」点「撤回申请」→ 确认 + reason → toast「已撤回」、行变
 *      「已撤回」；刷新后仍为已撤回（服务端持久化，反假绿锚点）；真 PG status=
 *      cancelled、decidedAt/decidedBy 有值、decisionNote=reason、无 grant；审计
 *      `employee.grant.request.cancel` 一行；目录 grantState 回到 none。
 *   D4 ADMIN 真 UI 登录 → 员工列表「授权申请」抽屉默认 pending 不出现该 cancelled
 *      条；`?status=cancelled` 能查到；summary.pending 回到取消前水平。
 *   D5 同员工可重新申请：A 真 UI 再次「申请开通」→ 201 新 pending（新 requestId），
 *      原 cancelled 仍在「我的申请」，ADMIN pending 抽屉只出现新 pending 一条。
 *   双视口 desktop/narrow 各跑一遍；每视口截图 ≤3（合计 ≤6）+ evidence JSON。
 *
 * ## 反假绿（契约 §2.4 / §4）
 *   把 D3 的撤回动作临时替换为 `simulateLocalCancelWithoutApi`（只把撤回按钮本地
 *   display:none、不发 POST /cancel），「反假绿锚点：刷新后我的申请仍应为已撤回
 *   （服务端持久化）」必须转红；内存原始字节逐字还原、sha256 一致后复跑双视口
 *   必须 2 passed。产物见 browser/anti-false-green.json。
 *
 * ## 边界
 *   不启动执行器/LLM：本旅程只证明业务用户从真 UI 申请并撤回 pending 申请、ADMIN
 *   真 UI 的 pending 队列不再出现该条、同员工可重新申请；不证明真实 LLM 会话
 *   （契约 §5 非目标）。员工/用户/版本为真 API 前置创建（账号导入不在本程）；
 *   ADMIN 登录、员工列表页、授权申请抽屉、工作台发现抽屉、申请/撤回动作均走真 UI。
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect, test, type Page, type Locator, type APIRequestContext,
} from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3121';
const WEB_BASE = process.env.ACF_WEB_BASE ?? 'http://127.0.0.1:5188';
// 本机 dev 库 admin 口令与 .env 历史不一致：口令由进程 env 注入，临时 ADMIN 由
// run 脚本（browser/temp-admin.mjs）在库外一次性创建/删除，不写进仓库。
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD
  ?? process.env.E2E_INITIAL_ADMIN_PASSWORD
  ?? 'admin123';
// 业务用户 A 口令：创建时写入，后续登录用同一口令。
const USER_PASS = process.env.ACF_GRANTCANCEL_USER_PASSWORD ?? 'GrantCancel2@123456';
const APPLY_REASON = 'R354 真栈验收：入职需要开通该员工（browser L4）';
const CANCEL_REASON = 'R354 真栈验收：选错员工，撤回申请';
const REAPPLY_REASON = 'R354 真栈验收：改选后重新申请该员工';

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(E2E_DIR, '..', '..', '..');
const API_DIR = join(REPO_ROOT, 'apps', 'admin-api');
const SHOT_DIR = join(
  REPO_ROOT, 'artifacts', 'verification', 'employee-grant-cancel-v1', 'browser',
);
const RUN_TAG = process.env.ACF_GRANTCANCEL_RUN_TAG ??
  `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

// ── 真 UI 文案（workbench.zh.ts / empList.zh.ts）──────────────────────────────
const STATE_NONE = '可申请';
const STATE_PENDING = '待审批';
const MY_REQUEST_CANCELLED = '已撤回';
const APPLY_TOAST = '申请已提交，等待管理员审批';
const CANCEL_TOAST = '已撤回';
const ADMIN_TRIGGER = '授权申请';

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
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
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
async function dbGrantRequestRows(
  employeeId: string, userId: number,
): Promise<DbGrantRequestRow[]> {
  return dbQuery<DbGrantRequestRow>(
    `SELECT "id", "employee_id" AS "employeeId", "user_id" AS "userId", "status",
            "reason", "decision_note" AS "decisionNote", "decided_by" AS "decidedBy",
            "grant_id" AS "grantId", "requested_at" AS "requestedAt",
            "decided_at" AS "decidedAt"
       FROM "employee_grant_request"
      WHERE "employee_id" = $1 AND "user_id" = $2
      ORDER BY "requested_at" ASC, "id" ASC`,
    [employeeId, userId],
  );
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
interface CancelResponseDto { id: string; status: 'cancelled'; decidedAt?: string; }
interface GrantRequestResponseDto {
  id: string; status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  requestedAt?: string; grantId?: string; decidedAt?: string;
}
interface DirectoryItemDto {
  employeeId: string; name: string; title: string | null;
  grantState: 'granted' | 'pending' | 'none'; pendingRequestId: string | null;
}
interface DirectoryListDto { data: DirectoryItemDto[]; total: number; page: number; pageSize: number; }
interface MyRequestDto {
  id: string; employeeName: string; status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  reason: string | null; decisionNote: string | null;
}
interface MyRequestListDto { data: MyRequestDto[]; total: number; }
interface AdminRequestDto {
  id: string; employeeId: string; employeeName: string; username: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled'; reason: string | null;
}
interface AdminRequestListDto { data: AdminRequestDto[]; total: number; }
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
  capabilityKey: string;
  username: string;
  userId: number;
  adminUsername: string;
  adminUserId: number | null;
  baselinePending: number;
  requestId: string;
  cancelledRequestId: string;
  reappliedRequestId: string;
  pageTexts: Record<string, string>;
  gaps: string[];
  screenshots: string[];
  pageErrors: string[];
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[employee-grant-cancel-v1] ${msg}`);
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
async function adminRequests(
  request: APIRequestContext, token: string, status: 'pending' | 'cancelled',
): Promise<AdminRequestListDto> {
  const resp = await request.get(
    `${API_BASE}/api/employee-grant-requests?status=${status}&page=1&pageSize=100`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  expect(resp.status(), `admin ${status} requests: ${await resp.text().catch(() => '')}`)
    .toBe(200);
  return unwrap<AdminRequestListDto>(resp);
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
function myRequestRow(page: Page, employeeName: string): Locator {
  return page.getByTestId('employee-directory-my-request')
    .filter({ hasText: employeeName }).first();
}
async function ensureMyRequestRow(page: Page, employeeName: string): Promise<Locator> {
  await expect(page.getByTestId('employee-directory-my-requests-loading'))
    .toBeHidden({ timeout: 15_000 }).catch(() => undefined);
  const row = myRequestRow(page, employeeName);
  await expect(row, `「我的申请」应包含 ${employeeName}`).toBeVisible({ timeout: 20_000 });
  return row;
}
async function applyViaDirectory(
  page: Page,
  p: Provisioned,
  ev: Evidence,
  reasonText: string,
  key: 'apply' | 'reapply',
): Promise<GrantRequestResponseDto> {
  const row = await ensureDirectoryRow(page, p.employeeName);
  await expect(row, `发现员工抽屉应包含 ${p.employeeName}`).toBeVisible({ timeout: 20_000 });
  const status = row.getByTestId('employee-directory-status');
  await expect(status, '申请前目录行状态应为可申请')
    .toHaveAttribute('data-grant-state', 'none');
  await expect(status).toContainText(STATE_NONE);
  const apply = row.getByTestId('employee-directory-apply');
  await expect(apply, '可申请行应有「申请开通」按钮').toBeVisible({ timeout: 10_000 });
  await apply.click();

  const reason = page.getByTestId('employee-directory-reason');
  await expect(reason, '申请理由输入框应出现').toBeVisible({ timeout: 10_000 });
  await reason.fill(reasonText);
  const postRequest = page.waitForResponse(
    (r) => r.url().includes(`/api/employee-desk/${p.employeeId}/access-requests`)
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
  expect(posted.reason, 'POST 载荷 reason 必须等于抽屉输入').toBe(reasonText);
  ev.apiAssertions[key] = {
    employeeId: p.employeeId, status: resp.status(), request: posted, response: body,
  };
  // toast 3s 后消失：在重新「加载更多」前先断言，避免被目录翻页耗时吞掉。
  const toast = page.locator('.ant-message-notice').filter({ hasText: APPLY_TOAST }).first();
  await expect(toast, '申请成功 toast 应出现').toBeVisible({ timeout: 15_000 });
  // 成功回调会 loadFirstPage() 重置到第 1 页；目标行可能不在前 20，重新加载更多后再断言。
  const rowAfter = await ensureDirectoryRow(page, p.employeeName);
  const statusAfter = rowAfter.getByTestId('employee-directory-status');
  await expect(statusAfter, '申请成功后行状态应变「待审批」')
    .toHaveAttribute('data-grant-state', 'pending', { timeout: 15_000 });
  await expect(statusAfter).toContainText(STATE_PENDING);
  // 受控 Modal 关闭有退场动画：等它真正不可见再返回，避免截图捕到半关闭弹窗。
  await expect(page.getByTestId('employee-directory-apply-modal'))
    .toBeHidden({ timeout: 10_000 }).catch(() => undefined);
  return body;
}

// ── 我的申请 / 撤回 ─────────────────────────────────────────────────────────
function waitCancelResponse(page: Page, requestId: string) {
  return page.waitForResponse(
    (r) => r.url().includes(`/api/employee-desk/access-requests/${requestId}/cancel`)
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  ).catch(() => null);
}
/**
 * 反假绿变异专用：只把撤回按钮本地 display:none、不发 POST /cancel。
 * 正常路径绝不调用。刷新后服务端仍为 pending，锚点断言必须转红。
 */
export async function simulateLocalCancelWithoutApi(
  page: Page, employeeName: string,
): Promise<void> {
  const row = myRequestRow(page, employeeName);
  const button = row.getByTestId('employee-directory-my-request-cancel');
  await expect(button, '变异体：pending 行撤回按钮应存在').toBeVisible({ timeout: 15_000 });
  await button.evaluate((el) => {
    el.setAttribute('data-cancel-mutant', 'local-only');
    el.setAttribute('aria-hidden', 'true');
    (el as HTMLElement).style.display = 'none';
  });
  console.log('[employee-grant-cancel-v1] ANTI-FALSE-GREEN MUTANT: '
    + '撤回按钮仅本地隐藏，未发 POST /cancel');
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
    .filter({ hasText: username });
}

interface Provisioned {
  employeeId: string;
  employeeName: string;
  versionId: string;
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
  const prefix = `gcan-${label}-${suffix}`;
  const employeeName = `${prefix}-emp`;
  const username = `${prefix}-user`;
  const capabilityKey = `grantcancel.${label}.${suffix}`;

  // 1) 能力：发布版本的能力集非空且 key 真实存在。
  const capResp = await request.post(`${API_BASE}/api/capabilities`, {
    headers: hdr,
    data: {
      key: capabilityKey,
      kind: 'skill',
      label: '授权申请撤销验收只读能力',
      visibility: 'global',
      manifest: { name: capabilityKey, description: 'R354 真栈验收能力' },
    },
  });
  expect(capResp.status(), `create capability: ${await capResp.text().catch(() => '')}`)
    .toBe(201);
  CLEANUP.capabilityKey = capabilityKey;

  // 2) 员工。
  const empResp = await request.post(`${API_BASE}/api/employees`, {
    headers: hdr,
    data: { name: employeeName, title: '授权申请撤销验收工位' },
  });
  expect(empResp.status(), `create employee: ${await empResp.text().catch(() => '')}`).toBe(201);
  const employee = await unwrap<{ id: string }>(empResp);
  CLEANUP.employeeIds.push(employee.id);
  log(ev, `employee ready: ${employee.id} (${employeeName})`);

  // 3) 草稿版本 + 发布（工作台员工目录要求员工 published 且 currentVersion published）。
  const draftResp = await request.post(`${API_BASE}/api/employees/${employee.id}/versions`, {
    headers: hdr,
    data: {
      personaPrompt: '[r354] 你是授权申请撤销验收员工，只做只读能力演示。',
      capabilitySet: [capabilityKey],
      changelog: 'R354 授权申请撤销真栈验收初版',
    },
  });
  expect(draftResp.status(), `create draft: ${await draftResp.text().catch(() => '')}`).toBe(201);
  const draft = await unwrap<{ id: string }>(draftResp);
  const pubResp = await request.post(
    `${API_BASE}/api/employees/${employee.id}/versions/${draft.id}/publish`,
    { headers: hdr, data: { changelog: 'R354 授权申请撤销真栈验收发布' } },
  );
  expect(pubResp.status(), `publish: ${await pubResp.text().catch(() => '')}`).toBe(201);
  const published = await unwrap<{ id: string; status: string }>(pubResp);
  expect(published.status).toBe('published');
  log(ev, `version published: ${published.id}`);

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
  CLEANUP.username = username;
  log(ev, `user ready: ${username} (id=${user.id})`);

  const targetLogin = await apiLogin(request, username, USER_PASS);
  const baselinePending = await adminSummary(request, admin.accessToken);

  return {
    employeeId: employee.id,
    employeeName,
    versionId: published.id,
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

// 清理：每个视口跑完删除本视口创建的业务用户/员工/能力（申请/授权/版本随 FK 级联）。
const CLEANUP: { employeeIds: string[]; username: string | null; capabilityKey: string | null } = {
  employeeIds: [], username: null, capabilityKey: null,
};
async function cleanupFixtures(): Promise<void> {
  const employeeIds = [...CLEANUP.employeeIds];
  const username = CLEANUP.username;
  const capabilityKey = CLEANUP.capabilityKey;
  CLEANUP.employeeIds = [];
  CLEANUP.username = null;
  CLEANUP.capabilityKey = null;
  if (employeeIds.length === 0 && !username && !capabilityKey) return;
  try {
    if (employeeIds.length > 0) {
      await dbQuery(`DELETE FROM "employee_grant_request" WHERE "employee_id" = ANY($1::uuid[])`, [employeeIds]);
      await dbQuery(`DELETE FROM "employee_grant" WHERE "employee_id" = ANY($1::uuid[])`, [employeeIds]);
      await dbQuery(`DELETE FROM "employee" WHERE "id" = ANY($1::uuid[])`, [employeeIds]);
    }
    if (username) {
      await dbQuery(`DELETE FROM "employee_grant_request" WHERE "user_id" = (SELECT "id" FROM "users" WHERE "username" = $1)`, [username]);
      await dbQuery(`DELETE FROM "employee_grant" WHERE "user_id" = (SELECT "id" FROM "users" WHERE "username" = $1)`, [username]);
      await dbQuery(`DELETE FROM "users" WHERE "username" = $1`, [username]);
    }
    if (capabilityKey) {
      await dbQuery(`DELETE FROM "capabilities" WHERE "key" = $1`, [capabilityKey]);
    }
    console.log(`[employee-grant-cancel-v1] cleanup done: employees=${employeeIds.length} user=${username ?? '-'}`);
  } catch (err) {
    console.warn(`[employee-grant-cancel-v1] cleanup failed (best-effort): ${String(err)}`);
  }
}

test.afterEach(async () => {
  await cleanupFixtures();
});

test('员工授权申请撤销 v1 真栈 L4：A UI 申请 → 我的申请撤回 → ADMIN 队列移除 → 可重新申请', async (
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
    capabilityKey: '',
    username: '',
    userId: 0,
    adminUsername: ADMIN_USER,
    adminUserId: null,
    baselinePending: 0,
    requestId: '',
    cancelledRequestId: '',
    reappliedRequestId: '',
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
  const grantBefore = await dbGrantRows(p.employeeId, p.userId);
  expect(grantBefore.length, 'D1 A 不应有 grant').toBe(0);
  const requestsBefore = await dbGrantRequestRows(p.employeeId, p.userId);
  expect(requestsBefore.length, 'D1 A 不应已有申请').toBe(0);
  const dirBefore = await directoryItem(request, p.userToken, p.employeeId);
  expect(dirBefore?.grantState, 'D1 目录 grantState 应为 none').toBe('none');
  expect(dirBefore?.pendingRequestId, 'D1 目录 pendingRequestId 应为 null').toBeNull();
  ev.dbAssertions.afterProvision = {
    employee: employeeDb,
    version: versionDb,
    user: userDb,
    admin: adminDb,
    grants: grantBefore,
    requests: requestsBefore,
  };
  ev.apiAssertions.provision = {
    employeeId: p.employeeId,
    employeeName: p.employeeName,
    versionId: p.versionId,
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
  const applied = await applyViaDirectory(page, p, ev, APPLY_REASON, 'apply');
  p.requestId = applied.id;
  ev.requestId = applied.id;
  ev.cancelledRequestId = applied.id;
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
  const dirPending = await directoryItem(request, p.userToken, p.employeeId);
  expect(dirPending?.grantState, 'D2 目录 E1 grantState 应为 pending').toBe('pending');
  expect(dirPending?.pendingRequestId, 'D2 目录 pendingRequestId 应为申请 id').toBe(applied.id);
  const myApplied = await myRequests(request, p.userToken);
  expect(myApplied.data.some((row) => row.id === applied.id && row.status === 'pending'),
    'D2 我的申请应包含 pending 行').toBe(true);
  ev.dbAssertions.afterApply = { request: pendingDb, audit: createAudits, directory: dirPending };
  log(ev, 'D2 done: A 从发现员工提交申请，行变待审批 + toast');

  // ── D3 A 真 UI：我的申请 → 撤回 → 已撤回 + toast ─────────────────────────────
  const pendingMyRow = await ensureMyRequestRow(page, p.employeeName);
  await expect(pendingMyRow.getByTestId('employee-directory-my-request-status'),
    '「我的申请」申请后应显示待审批')
    .toHaveAttribute('data-status', 'pending');
  await expect(pendingMyRow.getByTestId('employee-directory-my-request-status'))
    .toContainText(STATE_PENDING);
  const cancelButton = pendingMyRow.getByTestId('employee-directory-my-request-cancel');
  await expect(cancelButton, 'pending 行应显示「撤回申请」按钮').toBeVisible({ timeout: 10_000 });
  await pendingMyRow.scrollIntoViewIfNeeded();
  ev.pageTexts.myRequestsPending = (await page.getByTestId('employee-directory-my-requests')
    .innerText()).slice(0, 1600);
  await page.waitForTimeout(300);
  await shot(page, ev, '1-my-requests-pending');
  log(ev, 'D3a done: 我的申请显示 pending 行 + 撤回按钮');

  // ── UI-CANCEL-BEGIN ──
  const cancelResponsePromise = waitCancelResponse(page, p.requestId);
  await pendingMyRow.getByTestId('employee-directory-my-request-cancel').click();
  const cancelModal = page.locator('.ant-modal:visible')
    .filter({ has: page.getByTestId('employee-directory-cancel-modal') }).first();
  await expect(cancelModal, '撤回确认弹窗应打开').toBeVisible({ timeout: 15_000 });
  await cancelModal.getByTestId('employee-directory-cancel-reason').fill(CANCEL_REASON);
  await cancelModal.getByTestId('employee-directory-cancel-confirm').click();
  // ── UI-CANCEL-END ──

  // 反假绿变异体只本地隐藏按钮、不发请求；正常路径不会有该标记。
  const localMutant = await page.locator('[data-cancel-mutant="local-only"]').count() > 0;
  if (!localMutant) {
    const cancelResponse = await Promise.race([
      cancelResponsePromise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 8_000)),
    ]);
    expect(cancelResponse, '撤回 UI 必须发出 POST /cancel 请求').not.toBeNull();
    expect([200, 201], `UI 撤回应成功：${await cancelResponse!.text().catch(() => '')}`)
      .toContain(cancelResponse!.status());
    const cancelBody = await unwrap<CancelResponseDto>(cancelResponse!);
    expect(cancelBody.status, '撤回响应 status').toBe('cancelled');
    expect(cancelBody.id, '撤回响应 id').toBe(p.requestId);
    expect(cancelBody.decidedAt, '撤回响应应带 decidedAt').toBeTruthy();
    ev.apiAssertions.cancel = {
      status: cancelResponse!.status(),
      requestId: p.requestId,
      response: cancelBody,
    };

    const cancelledToast = page.locator('.ant-message-notice')
      .filter({ hasText: CANCEL_TOAST }).first();
    await expect(cancelledToast, '撤回成功 toast「已撤回」应出现')
      .toBeVisible({ timeout: 15_000 });
    const cancelledMyRow = await ensureMyRequestRow(page, p.employeeName);
    await expect(cancelledMyRow.getByTestId('employee-directory-my-request-status'),
      '撤回成功后我的申请状态应为已撤回')
      .toHaveAttribute('data-status', 'cancelled', { timeout: 15_000 });
    await expect(cancelledMyRow.getByTestId('employee-directory-my-request-status'))
      .toContainText(MY_REQUEST_CANCELLED);
    await expect(cancelledMyRow.getByTestId('employee-directory-my-request-cancel'),
      '非 pending 行不应再显示撤回按钮').toHaveCount(0);
    ev.pageTexts.myRequestsCancelled = (await page.getByTestId('employee-directory-my-requests')
      .innerText()).slice(0, 1600);
    // 等撤回确认弹窗退场动画结束再截图（否则会捕到「撤回申请」弹窗半关闭的中间态）。
    await expect(page.getByTestId('employee-directory-cancel-modal'))
      .toBeHidden({ timeout: 10_000 }).catch(() => undefined);
    // 成功后目录行异步刷新回「可申请」：等它落定并滚到「我的申请」，让截图可见已撤回 Tag。
    await expect((await ensureDirectoryRow(page, p.employeeName))
      .getByTestId('employee-directory-status'))
      .toHaveAttribute('data-grant-state', 'none', { timeout: 15_000 }).catch(() => undefined);
    await cancelledMyRow.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await shot(page, ev, '2-my-requests-cancelled');
    log(ev, 'D3b done: 我的申请已撤回 + toast');
  }

  // ── 反假绿锚点：撤回必须服务端持久化；刷新后「我的申请」仍应为已撤回 ─────────
  await page.reload();
  await openDiscoverDrawer(page);
  const persistedMyRow = await ensureMyRequestRow(page, p.employeeName);
  await expect(
    persistedMyRow.getByTestId('employee-directory-my-request-status'),
    '反假绿锚点：刷新后我的申请仍应为已撤回（服务端持久化）',
  ).toHaveAttribute('data-status', 'cancelled', { timeout: 20_000 });
  await expect(persistedMyRow.getByTestId('employee-directory-my-request-status'))
    .toContainText(MY_REQUEST_CANCELLED);
  log(ev, 'D3c done: 刷新后仍为已撤回（服务端持久化）');

  if (!localMutant) {
    const cancelledDb = await dbGrantRequest(p.requestId);
    expect(cancelledDb?.status, 'D3 真 DB 申请应为 cancelled').toBe('cancelled');
    expect(cancelledDb?.decidedAt, 'D3 cancelled 应有 decidedAt').not.toBeNull();
    expect(cancelledDb?.decidedBy, 'D3 decidedBy 应为业务用户 A').toBe(p.username);
    expect(cancelledDb?.decisionNote, 'D3 decisionNote 应等于撤回 reason').toBe(CANCEL_REASON);
    expect(cancelledDb?.grantId, 'D3 cancelled 不应关联 grant').toBeNull();
    expect(cancelledDb?.reason, 'D3 原申请 reason 保持不变').toBe(APPLY_REASON);
    const grantsAfterCancel = await dbGrantRows(p.employeeId, p.userId);
    expect(grantsAfterCancel.length, 'D3 撤回不应创建 grant').toBe(0);
    const cancelAudits = await dbAuditRows('employee.grant.request.cancel', p.requestId);
    expect(cancelAudits.length, 'D3 真审计 cancel 应 1 行').toBe(1);
    const cancelDetail = cancelAudits[0].detail ?? {};
    expect(cancelDetail.requestId, 'cancel 审计 detail.requestId').toBe(p.requestId);
    expect(cancelDetail.employeeId, 'cancel 审计 detail.employeeId').toBe(p.employeeId);
    expect(cancelDetail.userId, 'cancel 审计 detail.userId').toBe(p.userId);
    expect(cancelDetail.reason, 'cancel 审计 detail.reason').toBe(CANCEL_REASON);
    expect(cancelAudits[0].username, 'cancel 审计 actor 应为 A').toBe(p.username);
    const dirAfterCancel = await directoryItem(request, p.userToken, p.employeeId);
    expect(dirAfterCancel?.grantState, 'D3 撤回后目录 E1 应回到 none').toBe('none');
    expect(dirAfterCancel?.pendingRequestId, 'D3 撤回后 pendingRequestId 应为 null').toBeNull();
    ev.dbAssertions.afterCancel = {
      request: cancelledDb,
      grants: grantsAfterCancel,
      audit: cancelAudits,
      directory: dirAfterCancel,
    };
    const summaryAfterCancel = await adminSummary(request, p.adminToken);
    expect(summaryAfterCancel, '撤回后 summary.pending 应回到申请前基线')
      .toBe(p.baselinePending);
    ev.apiAssertions.summaryAfterCancel = summaryAfterCancel;
    log(ev, `D3d done: DB cancelled, 0 grant, audit=1, summary=${summaryAfterCancel}`);
  }

  // ── D4 ADMIN 真 UI：pending 抽屉不显示该 cancelled 条 ─────────────────────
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
    const cancelledRow = grantRequestRow(adminPage, p.employeeName, p.username);
    await expect(cancelledRow, 'ADMIN pending 抽屉不应出现已撤回的申请')
      .toHaveCount(0, { timeout: 20_000 });
    const adminPending = await adminRequests(request, p.adminToken, 'pending');
    expect(adminPending.data.some((row) => row.id === p.requestId),
      'ADMIN pending 列表不应包含 cancelled 申请').toBe(false);
    const adminCancelled = await adminRequests(request, p.adminToken, 'cancelled');
    const cancelledItem = adminCancelled.data.find((row) => row.id === p.requestId);
    expect(cancelledItem?.status, '?status=cancelled 应能查到该申请').toBe('cancelled');
    expect(cancelledItem?.employeeName, 'cancelled 列表员工名').toBe(p.employeeName);
    ev.apiAssertions.adminAfterCancel = {
      pendingHasCancelled: false,
      cancelledItem: cancelledItem ?? null,
    };
    ev.pageTexts.adminPendingAfterCancel = (await adminPage
      .getByTestId('employee-grant-requests-drawer').innerText()).slice(0, 1600);
    log(ev, 'D4a done: ADMIN pending 抽屉不含已撤回条，cancelled filter 可查到');

    // ── D5 同员工可重新申请（A 真 UI）───────────────────────────────────────
    await page.bringToFront();
    // 刷新后抽屉已打开；取消后目录行应回到可申请，直接再申请一次。
    const reapplied = await applyViaDirectory(page, p, ev, REAPPLY_REASON, 'reapply');
    p.requestId = reapplied.id;
    ev.reappliedRequestId = reapplied.id;
    expect(reapplied.id, '重新申请应生成新的 requestId').not.toBe(ev.cancelledRequestId);
    const requestsAfterReapply = await dbGrantRequestRows(p.employeeId, p.userId);
    expect(requestsAfterReapply.length, 'D5 真 DB 应有 2 条申请（cancelled + pending）').toBe(2);
    const oldRequest = requestsAfterReapply.find((row) => row.id === ev.cancelledRequestId);
    const newRequest = requestsAfterReapply.find((row) => row.id === reapplied.id);
    expect(oldRequest?.status, 'D5 原申请仍为 cancelled').toBe('cancelled');
    expect(newRequest?.status, 'D5 新申请为 pending').toBe('pending');
    expect(newRequest?.reason, 'D5 新申请 reason 逐字一致').toBe(REAPPLY_REASON);
    expect(newRequest?.decidedAt, 'D5 新申请无 decidedAt').toBeNull();
    const grantsAfterReapply = await dbGrantRows(p.employeeId, p.userId);
    expect(grantsAfterReapply.length, 'D5 重新申请仍不应创建 grant').toBe(0);
    const dirReapplied = await directoryItem(request, p.userToken, p.employeeId);
    expect(dirReapplied?.grantState, 'D5 目录应回到 pending').toBe('pending');
    expect(dirReapplied?.pendingRequestId, 'D5 目录 pendingRequestId 应为新申请')
      .toBe(reapplied.id);
    ev.dbAssertions.afterReapply = {
      requests: requestsAfterReapply,
      grants: grantsAfterReapply,
      directory: dirReapplied,
    };

    // 我的申请同时显示已撤回（旧）与待审批（新），截图 3。
    const allMyRows = page.getByTestId('employee-directory-my-request')
      .filter({ hasText: p.employeeName });
    await expect(allMyRows, 'D5 我的申请应同时显示 cancelled + pending 两条').toHaveCount(2);
    const cancelledTagRow = allMyRows.filter({ hasText: MY_REQUEST_CANCELLED }).first();
    const pendingTagRow = allMyRows.filter({ hasText: STATE_PENDING }).first();
    await expect(cancelledTagRow.getByTestId('employee-directory-my-request-status'))
      .toHaveAttribute('data-status', 'cancelled');
    await expect(pendingTagRow.getByTestId('employee-directory-my-request-status'))
      .toHaveAttribute('data-status', 'pending');
    ev.pageTexts.myRequestsReapplied = (await page.getByTestId('employee-directory-my-requests')
      .innerText()).slice(0, 1600);
    await page.getByTestId('employee-directory-my-requests').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await shot(page, ev, '3-my-requests-reapplied');
    log(ev, 'D5a done: 同员工重新申请 201 新 pending，旧条仍已撤回');

    // ADMIN 抽屉刷新后只出现新 pending 一条（若旧 cancelled 混入会是 2 条）。
    await adminPage.bringToFront();
    await adminPage.reload();
    await openGrantRequestsDrawer(adminPage);
    const newAdminRow = grantRequestRow(adminPage, p.employeeName, p.username);
    await expect(newAdminRow, 'D5 ADMIN pending 抽屉应出现新申请').toHaveCount(1, {
      timeout: 20_000,
    });
    await expect(newAdminRow).toHaveAttribute('data-status', 'pending');
    await expect(newAdminRow.getByTestId('grant-request-reason')).toContainText(REAPPLY_REASON);
    const summaryAfterReapply = await adminSummary(request, p.adminToken);
    expect(summaryAfterReapply, '重新申请后 summary.pending 应回到基线+1')
      .toBe(p.baselinePending + 1);
    ev.apiAssertions.adminAfterReapply = {
      rowCount: 1,
      reason: REAPPLY_REASON,
      summaryPending: summaryAfterReapply,
    };
    ev.pageTexts.adminPendingAfterReapply = (await adminPage
      .getByTestId('employee-grant-requests-drawer').innerText()).slice(0, 1600);
    log(ev, 'D5b done: ADMIN pending 抽屉仅新 pending 一条');
  } finally {
    await adminContext.close().catch(() => undefined);
  }

  // ── 证据收尾 ─────────────────────────────────────────────────────────────
  ev.gaps.push(
    '本旅程未启动执行器/LLM：只证明业务用户从真 UI 申请并撤回 pending 申请、刷新后'
    + '仍为已撤回、ADMIN pending 抽屉不显示 cancelled、同员工可重新申请；不证明撤回后'
    + '的真实 LLM 会话（契约 §5 非目标）。员工/用户/版本为真 API 前置创建（账号导入'
    + '不在本程）；ADMIN 登录、员工列表页、授权申请抽屉、工作台发现抽屉、申请/撤回/'
    + '重新申请动作均为真 UI。撤回申请记录仍对本人可见（「我的申请」显示已撤回），'
    + 'ADMIN pending 队列不再出现；为满足截图 ≤6 的硬上限，ADMIN 抽屉的「不显示」'
    + '以行数 0 + API/DB 断言证明，末态见 pageTexts/evidence JSON。',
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
