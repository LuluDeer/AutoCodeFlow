/**
 * 记忆升格结果通知 v1 · 真栈浏览器 L4 旅程（R360 切片 D）。
 * Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis；不启动 LLM/执行器。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium。手工执行：
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *   cd apps/admin-api && npm run build          # dist 需含 approve/reject 写通知 + 收件箱/已读 API
 *   node artifacts/verification/memory-promotion-notification-v1/browser/temp-users.mjs create
 *   cd apps/admin-web && npx playwright test \
 *     -c scripts/playwright.memory-promotion-notification.config.ts
 *   node .../browser/temp-users.mjs delete
 * 或用 browser/run-full.mjs 一次编排（build/migration/dist 门禁/临时账号/清理/证据）。
 *
 * ## 旅程（契约 docs/plan/memory-promotion-notification-v1.md §2.4）
 *   D0 前置：迁移 225（升格申请）+ 227（user_notification）已在 dev 库；临时 ADMIN /
 *      业务用户 A 由库外 bcrypt 脚本创建；真 API 前置能力 → 员工 → 草稿版本 → 发布
 *      → A 一条 active grant（工作台「我的员工」可见性）；A 收件箱/未读基线 0。
 *   D1 用户 A 真 UI：登录 → 工作台选中员工 → 记忆抽屉私人 tab → 填中文+特殊字符内容、
 *      敏感级 internal → 提交 ⇒ toast「已记住」+ 列表出现 + 真 DB private 行；
 *      行内「申请升格」→ 填理由 → 确认 ⇒ toast「已提交升格申请，等待管理员审批」+
 *      真 DB request pending。截图 ①。
 *   D2 ADMIN 真 UI：员工详情「记忆升格」面板看到 A 的 pending 行 →「批准」→ 确认
 *      填 note ⇒ toast「已批准，团队记忆已生成」+ 行状态刷新「已批准」；真 DB
 *      request approved + team memory 行 + 审计 promote；截图 ②。
 *      真 PG 副作用：user_notification 1 行 kind=employee.memory.promotion.approved、
 *      payload{requestId,employeeId,memoryId,promotedMemoryId,note,decidedBy}、read_at NULL；
 *      收件箱 API unread-count=1。
 *   D3 A 刷新顶栏铃铛 unread=1 → 点铃铛 Dropdown 逐字显示「记忆升格已批准」
 *      → 点单条「标记已读」⇒ 计数即刻 0、read_at 非 NULL；刷新后仍 0；截图 ③。
 *   双视口 desktop/narrow 各跑一遍；每视口截图 ≤3（合计 ≤6）+ evidence JSON。
 *
 * ## 反假绿（契约 §4）
 *   把 D3 的 `markReadViaUi`（真 UI 调用 read API）临时替换为 `markReadLocalHide`
 *   （只把列表项本地 display:none、不调 API），「反假绿锚点：铃铛计数应归零 /
 *   已读响应应带 readAt / 真 PG read_at 应被写入 / 刷新后未读数应为 0」断言必须转红；
 *   cp 逐字还原 + diff -q 0 + sha256 一致后复跑双视口必须 2 passed。产物见
 *   browser/anti-false-green.json。
 *
 * ## 边界
 *   不启动执行器/LLM：只证明 UI 写私人记忆→UI 申请升格→ADMIN UI 批准→通知落库→
 *   A 顶栏铃铛「记忆升格已批准」→ 单条已读计数归零且刷新后仍 0；不证明真实 LLM
 *   会话、拒绝路径 UI（由 A/C 切片覆盖）、跨浏览器。能力/员工/版本/grant 为真 API
 *   前置创建；业务用户 A 与临时 ADMIN 为库外 bcrypt 一次性账号。
 */
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import {
  mkdirSync, readFileSync, statSync, writeFileSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect, test, type Page, type Locator, type APIRequestContext,
} from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3125';
const WEB_BASE = process.env.ACF_WEB_BASE ?? 'http://127.0.0.1:5192';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required for real-stack L4 (see temp-users.mjs)`);
  }
  return value;
}
// 临时 ADMIN / 业务用户 A 由 temp-users.mjs 库外 bcrypt 创建，口令不写进仓库。
const ADMIN_USER = requiredEnv('ACF_MPNOTIFY_ADMIN_USERNAME');
const ADMIN_PASS = requiredEnv('ACF_MPNOTIFY_ADMIN_PASSWORD');
const USER_NAME = requiredEnv('ACF_MPNOTIFY_USER_USERNAME');
const USER_PASS = requiredEnv('ACF_MPNOTIFY_USER_PASSWORD');
const PROMOTE_REASON = 'R360 真栈验收：客户续约偏好应沉淀为团队事实（browser L4）';
const APPROVE_NOTE = 'R360 真栈验收：批准升格';
const MEMORY_CONTENT =
  'R360 升格通知验收｜客户「远舟」续约偏好：深色主题 & <加急>，折扣 100% 不变；路径 C:\\temp\\_x';
const KIND_APPROVED = 'employee.memory.promotion.approved';
const APPROVED_TITLE = '记忆升格已批准';

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(E2E_DIR, '..', '..', '..');
const API_DIR = join(REPO_ROOT, 'apps', 'admin-api');
const SHOT_DIR = join(
  REPO_ROOT,
  'artifacts', 'verification', 'memory-promotion-notification-v1', 'browser',
);
const RUN_TAG = process.env.ACF_MPNOTIFY_RUN_TAG ??
  `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const DEFAULT_PROJECT_ID = '00000000-0000-0000-0000-000000000001';

// ── 真 UI 文案 ────────────────────────────────────────────────────────────────
const TAB_PRIVATE = '私人记忆';
const EMPTY_PRIVATE = '还没有记忆';
const ONLY_MINE_TEXT = '只有你能看见这些记忆';
const SENSITIVITY_INTERNAL = '内部';
const ADDED_TOAST = '已记住';
const PROMOTE_TOAST = '已提交升格申请，等待管理员审批';
const PROMOTE_DIALOG_TITLE = '申请升格为团队记忆';
const STATUS_PENDING = '待审批';
const STATUS_APPROVED = '已批准';
const APPROVE_TOAST = '已批准，团队记忆已生成';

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
async function pollUntil<T>(
  read: () => Promise<T>,
  ok: (value: T) => boolean,
  timeoutMs = 12_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T | undefined;
  while (Date.now() < deadline) {
    last = await read();
    if (ok(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return last as T;
}

interface DbMigrationRow {
  tableName: string | null;
  notifications: number;
  promotions: number;
}
async function dbMigrations(): Promise<DbMigrationRow> {
  return (
    (
      await dbQuery<DbMigrationRow>(
        `SELECT to_regclass('public.user_notification')::text AS "tableName",
             (SELECT count(*) FROM migrations
               WHERE name LIKE '%CreateUserNotification%')::int AS "notifications",
             (SELECT count(*) FROM migrations
               WHERE name LIKE '%CreateMemoryPromotionRequest%')::int AS "promotions"`,
      )
    )[0] ?? { tableName: null, notifications: 0, promotions: 0 }
  );
}
interface DbEmployeeRow {
  id: string; name: string; status: string; currentVersionId: string | null;
}
interface DbVersionRow {
  id: string; status: string; capabilitySet: string[];
}
interface DbUserRow {
  id: number; username: string; role: string; isActive: boolean;
}
interface DbGrantRow {
  id: string; employeeId: string; userId: number; status: string; grantedBy: string | null;
}
interface DbMemoryRow {
  id: string; employeeId: string; ownerUserId: number | null; scope: string;
  teamId: string | null; content: string; sensitivity: string;
  promotedFrom: string | null; createdAt: Date | string;
}
interface DbPromotionRow {
  id: string; memoryId: string; employeeId: string; requesterUserId: number;
  teamId: string; status: string; reason: string | null; decisionNote: string | null;
  decidedAt: Date | string | null; decidedBy: string | null;
  promotedMemoryId: string | null; createdAt: Date | string; updatedAt: Date | string;
}
interface DbAuditRow {
  id: number; action: string; resourceId: string | null;
  detail: Record<string, unknown> | null; username: string | null;
}
interface DbNotificationRow {
  id: string; kind: string; payload: Record<string, unknown>;
  readAt: Date | string | null; createdAt: Date | string;
}

async function dbEmployee(employeeId: string): Promise<DbEmployeeRow | null> {
  return (await dbQuery<DbEmployeeRow>(
    `SELECT "id", "name", "status", "current_version_id" AS "currentVersionId"
       FROM "employee" WHERE "id" = $1`, [employeeId],
  ))[0] ?? null;
}
async function dbVersion(versionId: string): Promise<DbVersionRow | null> {
  return (await dbQuery<DbVersionRow>(
    `SELECT "id", "status", "capability_set" AS "capabilitySet"
       FROM "employee_version" WHERE "id" = $1`, [versionId],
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
async function dbGrantRows(employeeId: string, userId?: number): Promise<DbGrantRow[]> {
  const sql = userId === undefined
    ? `SELECT "id", "employee_id" AS "employeeId", "user_id" AS "userId", "status",
              "granted_by" AS "grantedBy"
         FROM "employee_grant" WHERE "employee_id" = $1`
    : `SELECT "id", "employee_id" AS "employeeId", "user_id" AS "userId", "status",
              "granted_by" AS "grantedBy"
         FROM "employee_grant" WHERE "employee_id" = $1 AND "user_id" = $2`;
  return dbQuery<DbGrantRow>(sql, userId === undefined ? [employeeId] : [employeeId, userId]);
}
async function dbMemoryRows(employeeId: string): Promise<DbMemoryRow[]> {
  return dbQuery<DbMemoryRow>(
    `SELECT "id", "employee_id" AS "employeeId", "owner_user_id" AS "ownerUserId",
            "scope", "team_id" AS "teamId", "content", "sensitivity",
            "promoted_from" AS "promotedFrom", "created_at" AS "createdAt"
       FROM "memory" WHERE "employee_id" = $1
      ORDER BY "created_at" ASC, "id" ASC`, [employeeId],
  );
}
async function dbPromotionRow(requestId: string): Promise<DbPromotionRow | null> {
  return (await dbQuery<DbPromotionRow>(
    `SELECT "id", "memory_id" AS "memoryId", "employee_id" AS "employeeId",
            "requester_user_id" AS "requesterUserId", "team_id" AS "teamId", "status",
            "reason", "decision_note" AS "decisionNote", "decided_at" AS "decidedAt",
            "decided_by" AS "decidedBy", "promoted_memory_id" AS "promotedMemoryId",
            "created_at" AS "createdAt", "updated_at" AS "updatedAt"
       FROM "memory_promotion_request" WHERE "id" = $1`, [requestId],
  ))[0] ?? null;
}
async function dbPromotionCount(employeeId: string): Promise<number> {
  const rows = await dbQuery<{ n: number }>(
    `SELECT count(*)::int AS "n" FROM "memory_promotion_request" WHERE "employee_id" = $1`,
    [employeeId],
  );
  return rows[0]?.n ?? -1;
}
async function dbAuditRows(action: string, resourceId: string): Promise<DbAuditRow[]> {
  return dbQuery<DbAuditRow>(
    `SELECT "id", "action", "resourceId", "detail", "username"
       FROM "audit_logs" WHERE "action" = $1 AND "resourceId" = $2 ORDER BY "id" ASC`,
    [action, resourceId],
  );
}
async function dbNotifications(userId: number): Promise<DbNotificationRow[]> {
  return dbQuery<DbNotificationRow>(
    `SELECT "id", "kind", "payload", "read_at" AS "readAt", "created_at" AS "createdAt"
       FROM "user_notification" WHERE "user_id" = $1
      ORDER BY "created_at" DESC, "id" DESC`, [userId],
  );
}
/** 同一临时业务用户 A 被 desktop/narrow/反假绿多轮复用：每轮前清空本轮拥有的行。 */
async function resetUserState(userId: number): Promise<void> {
  await dbQuery(`DELETE FROM "user_notification" WHERE "user_id" = $1`, [userId]);
  await dbQuery(`DELETE FROM "employee_grant_request" WHERE "user_id" = $1`, [userId]);
  await dbQuery(`DELETE FROM "employee_grant" WHERE "user_id" = $1`, [userId]);
}

// ── 证据 ────────────────────────────────────────────────────────────────────
interface MemoryDto {
  id: string; employeeId: string; content: string;
  sensitivity: string; scope: string; createdAt: string;
}
interface PromotionDto {
  id: string; memoryId: string; employeeId: string; requesterUserId: number;
  teamId: string; status: 'pending' | 'approved' | 'rejected'; reason: string | null;
  decisionNote: string | null; decidedAt: string | null; decidedBy: string | null;
  promotedMemoryId: string | null; requesterUsername?: string | null;
}
interface NotificationRowDto {
  id: string; kind: string; payload: Record<string, unknown>;
  readAt: string | null; createdAt: string;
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
  migrations: DbMigrationRow | null;
  buildIdentity: { mainSha256: string; mainMtime: string } | null;
  employeeId: string;
  employeeName: string;
  versionId: string;
  capabilityKey: string;
  username: string;
  userId: number;
  adminUsername: string;
  adminUserId: number | null;
  memoryId: string;
  requestId: string;
  promotedMemoryId: string;
  notificationId: string;
  unreadBefore: number;
  unreadAfterApprove: number;
  unreadAfterMarkRead: number;
  unreadAfterReload: number;
  pageTexts: Record<string, string>;
  gaps: string[];
  screenshots: string[];
  pageErrors: string[];
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[memory-promotion-notification-v1] ${msg}`);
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
  // Drawer/Modal/Dropdown 都是 fixed/portal 浮层：用视口截图，避免 fullPage 重排丢浮层。
  await page.screenshot({ path: file, animations: 'disabled' });
  ev.screenshots.push(file);
}
function readBuildIdentity(): { mainSha256: string; mainMtime: string } | null {
  try {
    const main = join(API_DIR, 'dist', 'main.js');
    const buf = readFileSync(main);
    return {
      mainSha256: createHash('sha256').update(buf).digest('hex'),
      mainMtime: statSync(main).mtime.toISOString(),
    };
  } catch {
    return null;
  }
}
async function unreadCount(request: APIRequestContext, token: string): Promise<number> {
  const resp = await request.get(`${API_BASE}/api/user-notifications/unread-count`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(resp.status(), `unread-count: ${await resp.text().catch(() => '')}`).toBe(200);
  const data = await unwrap<{ count: number }>(resp);
  expect(typeof data.count, 'unread-count.count 应为 number').toBe('number');
  return data.count;
}

// ── 工作台 / 记忆抽屉 ────────────────────────────────────────────────────────
async function openWorkbenchRailIfNeeded(page: Page) {
  await page.getByTestId('workbench-shell').waitFor({ timeout: 20_000 });
  const railToggle = page.getByTestId('workbench-rail-toggle');
  if (await railToggle.isVisible().catch(() => false)) {
    await railToggle.click();
    await page.waitForTimeout(300);
  }
}
async function selectEmployee(page: Page, employeeName: string) {
  const section = page.getByTestId('workbench-employees');
  await expect(section, '工作台「我的员工」区应渲染').toBeVisible({ timeout: 20_000 });
  const row = section.getByTestId('workbench-rail-employee')
    .filter({ hasText: employeeName }).first();
  await expect(row, `「我的员工」应包含 ${employeeName}`).toBeVisible({ timeout: 20_000 });
  await row.click();
}
async function openMemoryDrawer(page: Page) {
  const trigger = page.getByTestId('workbench-employee-memory');
  await expect(trigger, '选中员工后应出现「私人记忆」入口').toBeVisible({ timeout: 20_000 });
  await trigger.click();
  await expect(page.getByTestId('employee-memory-drawer'), '记忆抽屉应打开')
    .toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);
}

/** D1 正常路径：抽屉表单 UI 填写后的提交动作（反假绿时可由 mutant 替换）。 */
async function submitMemoryFormViaUi(
  page: Page, p: Provisioned, ev: Evidence,
): Promise<MemoryDto> {
  const postMemory = page.waitForResponse(
    (r) => r.url().includes(`/api/employees/${p.employeeId}/memories`)
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await page.getByTestId('employee-memory-submit').click();
  const resp = await postMemory;
  expect(resp.status(), `UI 提交记忆应 201：${await resp.text().catch(() => '')}`).toBe(201);
  const created = await unwrap<MemoryDto>(resp);
  const posted = JSON.parse(resp.request().postData() ?? '{}') as {
    content?: string; sensitivity?: string; ownerUserId?: unknown;
  };
  expect(posted.content, 'POST 载荷内容必须等于 UI 输入').toBe(MEMORY_CONTENT);
  expect(posted.sensitivity, 'POST 载荷敏感级必须为 internal').toBe('internal');
  expect(posted).not.toHaveProperty('ownerUserId');
  ev.apiAssertions.createMemory = { status: resp.status(), request: posted, response: created };
  return created;
}

/** D1 行内「申请升格」→ 理由 → 确认（真 UI）。 */
async function applyPromotionViaUi(
  page: Page, p: Provisioned, ev: Evidence,
): Promise<PromotionDto> {
  const item = page.getByTestId('employee-memory-item').first();
  const promote = item.getByTestId('employee-memory-promote');
  await expect(promote, 'internal 记忆行应有「申请升格」入口').toBeVisible({ timeout: 10_000 });
  await promote.click();
  await expect(page.getByTestId('employee-memory-promote-dialog'), '申请升格弹窗应打开')
    .toBeVisible({ timeout: 15_000 });
  await expect(
    page.locator('.ant-modal:visible .ant-modal-title')
      .filter({ hasText: PROMOTE_DIALOG_TITLE }).first(),
    '申请升格弹窗标题应正确',
  ).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('employee-memory-promote-reason').fill(PROMOTE_REASON);
  await page.waitForTimeout(500);
  await shot(page, ev, '1-user-memory-promote');
  const postPromote = page.waitForResponse(
    (r) => r.url().includes(`/api/employees/${p.employeeId}/memories/${p.memoryId}/promote`)
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await page.getByTestId('employee-memory-promote-confirm').click();
  const resp = await postPromote;
  expect([200, 201], `UI 提交升格申请应成功：${await resp.text().catch(() => '')}`)
    .toContain(resp.status());
  const body = await unwrap<PromotionDto>(resp);
  expect(body.status, '申请响应 status=pending').toBe('pending');
  expect(body.id, '申请响应应带 request id').toBeTruthy();
  const posted = JSON.parse(resp.request().postData() ?? '{}') as { reason?: string };
  expect(posted.reason, 'POST 载荷 reason 必须等于 UI 输入').toBe(PROMOTE_REASON);
  expect(posted).not.toHaveProperty('employeeId');
  ev.apiAssertions.promote = { status: resp.status(), request: posted, response: body };
  return body;
}

// ── ADMIN 员工详情 / 记忆升格面板 ─────────────────────────────────────────────
function promotionRow(page: Page, username: string): Locator {
  return page.getByTestId('employee-memory-promotion-row')
    .filter({ hasText: username }).first();
}
async function openPromotionsPanel(page: Page, employeeId: string) {
  const ready = page.waitForResponse(
    (r) => r.url().includes(`/api/employees/${employeeId}/memory-promotions`)
      && r.request().method() === 'GET' && r.status() === 200,
    { timeout: 30_000 },
  );
  await page.goto(`/employees/${employeeId}`);
  await ready.catch(() => undefined);
  await expect(page.getByTestId('employee-memory-promotions'), '员工详情应渲染「记忆升格」面板')
    .toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(300);
}
/** D2 正常路径：面板 pending 行 →「批准」→ 确认。 */
async function approveViaUi(
  page: Page, p: Provisioned, ev: Evidence,
): Promise<{ requestId: string; status: 'approved'; promotedMemoryId: string }> {
  const row = promotionRow(page, p.username);
  await expect(row, 'ADMIN 面板应出现 A 的 pending 升格行').toBeVisible({ timeout: 20_000 });
  await expect(row.getByTestId('employee-memory-promotion-requester'))
    .toContainText(p.username);
  await expect(row.getByTestId('employee-memory-promotion-preview'))
    .toContainText(MEMORY_CONTENT.slice(0, 20));
  await expect(row.getByTestId('employee-memory-promotion-reason'))
    .toContainText(PROMOTE_REASON);
  await expect(row.getByTestId('employee-memory-promotion-status'))
    .toContainText(STATUS_PENDING);
  const approve = row.getByTestId('employee-memory-promotion-approve');
  await expect(approve, 'pending 行应有「批准」按钮').toBeVisible({ timeout: 10_000 });
  await approve.click();
  const modal = page.getByTestId('employee-memory-promotion-decision');
  await expect(modal, '批准确认弹窗应打开').toBeVisible({ timeout: 15_000 });
  await page.getByTestId('employee-memory-promotion-note').fill(APPROVE_NOTE);
  const postApprove = page.waitForResponse(
    (r) => r.url().includes(`/api/employees/${p.employeeId}/memory-promotions/`
      + `${p.requestId}/approve`) && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  const refresh = page.waitForResponse(
    (r) => r.url().includes(`/api/employees/${p.employeeId}/memory-promotions`)
      && r.request().method() === 'GET' && r.status() === 200,
    { timeout: 30_000 },
  );
  await page.getByTestId('employee-memory-promotion-decision-confirm').click();
  const resp = await postApprove;
  expect([200, 201], `UI 批准应成功：${await resp.text().catch(() => '')}`)
    .toContain(resp.status());
  const body = await unwrap<{ requestId: string; status: 'approved'; promotedMemoryId: string }>(resp);
  expect(body.status, '批准响应 status').toBe('approved');
  expect(body.promotedMemoryId, '批准响应应带 promotedMemoryId').toBeTruthy();
  ev.apiAssertions.approve = {
    status: resp.status(),
    request: JSON.parse(resp.request().postData() ?? '{}'),
    response: body,
  };
  await refresh.catch(() => undefined);
  return body;
}

/** D3 正常路径：真 UI 点单条「标记已读」，调用 read API。 */
async function markReadViaUi(
  page: Page, _p: Provisioned, ev: Evidence,
): Promise<void> {
  const bell = page.getByTestId('notify-bell');
  await expect(page.getByTestId('notification-bell'), '通知铃包裹槽位应渲染')
    .toBeVisible({ timeout: 15_000 });
  await expect(bell, '顶栏通知铃应渲染').toBeVisible({ timeout: 15_000 });
  const dropdown = page.getByTestId('notification-dropdown');
  if (!(await dropdown.isVisible().catch(() => false))) await bell.click();
  await expect(dropdown, '通知 Dropdown 应打开').toBeVisible({ timeout: 15_000 });
  const item = dropdown.getByTestId('notification-item')
    .filter({ hasText: APPROVED_TITLE }).first();
  await expect(item, 'Dropdown 应包含「记忆升格已批准」通知').toBeVisible({ timeout: 15_000 });
  const postRead = page.waitForResponse(
    (r) => /\/api\/user-notifications\/[^/]+\/read(?:\?|$)/.test(r.url())
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await item.getByTestId('notification-mark-read').click();
  const resp = await postRead;
  expect([200, 201], `单条已读 API 应成功：${await resp.text().catch(() => '')}`)
    .toContain(resp.status());
  const body = await unwrap<{ id: string; readAt: string | null }>(resp);
  expect(body.readAt, '反假绿锚点：已读响应应带 readAt').toBeTruthy();
  ev.apiAssertions.markRead = { status: resp.status(), response: body };
  log(ev, `D3 mark-read via UI: id=${body.id}, readAt=${body.readAt}`);
}

/** 反假绿变异锚点：正常路径绝不调用这个函数。 */
export async function markReadLocalHide(
  page: Page, _p: Provisioned, ev: Evidence,
): Promise<void> {
  await page.evaluate(() => {
    const item = document.querySelector('[data-testid="notification-item"]');
    if (item instanceof HTMLElement) item.style.display = 'none';
  });
  log(ev, 'ANTI-FALSE-GREEN MUTANT: 仅本地隐藏通知项，不调用 read API');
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
  memoryId: string;
  requestId: string;
}

/** D0：真 API 前置（能力 → 员工 → 草稿版本 → 发布 → A grant）+ 库外临时业务用户登录。 */
async function provisionAsAdmin(
  request: APIRequestContext, ev: Evidence, suffix: string,
): Promise<Provisioned> {
  const admin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
  const hdr = { Authorization: `Bearer ${admin.accessToken}` };
  const label = slug(ev.project);
  const prefix = `mpn-${label}-${suffix}`;
  const employeeName = `${prefix}-emp`;
  const capabilityKey = `mpnotify.${label}.${suffix}`;

  const capResp = await request.post(`${API_BASE}/api/capabilities`, {
    headers: hdr,
    data: {
      key: capabilityKey,
      kind: 'skill',
      label: '升格结果通知验收只读能力',
      visibility: 'global',
      manifest: { name: capabilityKey, description: 'R360 真栈验收能力' },
    },
  });
  expect(capResp.status(), `create capability: ${await capResp.text().catch(() => '')}`)
    .toBe(201);
  const empResp = await request.post(`${API_BASE}/api/employees`, {
    headers: hdr,
    data: { name: employeeName, title: '升格结果通知验收工位' },
  });
  expect(empResp.status(), `create employee: ${await empResp.text().catch(() => '')}`)
    .toBe(201);
  const employee = await unwrap<{ id: string }>(empResp);
  log(ev, `employee ready: ${employee.id} (${employeeName})`);

  const draftResp = await request.post(`${API_BASE}/api/employees/${employee.id}/versions`, {
    headers: hdr,
    data: {
      personaPrompt: '[r360] 你是升格结果通知验收员工，只做只读能力演示。',
      capabilitySet: [capabilityKey],
      changelog: 'R360 升格结果通知真栈验收初版',
    },
  });
  expect(draftResp.status(), `create draft: ${await draftResp.text().catch(() => '')}`).toBe(201);
  const draft = await unwrap<{ id: string }>(draftResp);
  const pubResp = await request.post(
    `${API_BASE}/api/employees/${employee.id}/versions/${draft.id}/publish`,
    { headers: hdr, data: { changelog: 'R360 升格结果通知真栈验收发布' } },
  );
  expect(pubResp.status(), `publish: ${await pubResp.text().catch(() => '')}`).toBe(201);
  const published = await unwrap<{ id: string; status: string }>(pubResp);
  expect(published.status).toBe('published');
  log(ev, `version published: ${published.id}`);

  // 业务用户 A 由 temp-users.mjs 库外 bcrypt 创建：这里只回读 + 登录。
  const userDb = await dbUserByUsername(USER_NAME);
  expect(userDb, '业务用户 A 应由 temp-users.mjs 预创建').not.toBeNull();
  expect(userDb?.role, '业务用户 A 角色 user').toBe('user');
  expect(userDb?.isActive, '业务用户 A active').toBe(true);
  const targetLogin = await apiLogin(request, USER_NAME, USER_PASS);
  const adminDb = await dbUserByUsername(ADMIN_USER);
  expect(adminDb?.role, '临时 ADMIN 角色 admin').toBe('admin');
  expect(adminDb?.isActive, '临时 ADMIN active').toBe(true);

  // A 一条 active grant：工作台「我的员工」可见性（私人记忆归属不等于授权）。
  const grantResp = await request.post(`${API_BASE}/api/employees/${employee.id}/grants`, {
    headers: hdr,
    data: { principalKind: 'user', userId: userDb!.id, capabilitySubset: [] },
  });
  expect(grantResp.status(), `create grant A: ${await grantResp.text().catch(() => '')}`).toBe(201);
  const grant = await unwrap<{ id: string; status: string }>(grantResp);
  expect(grant.status).toBe('active');

  ev.apiAssertions.provision = {
    employeeId: employee.id,
    employeeName,
    versionId: published.id,
    capabilityKey,
    username: USER_NAME,
    userId: userDb!.id,
    adminUsername: ADMIN_USER,
    adminUserId: adminDb?.id ?? null,
    grantId: grant.id,
  };
  return {
    employeeId: employee.id,
    employeeName,
    versionId: published.id,
    capabilityKey,
    username: USER_NAME,
    userId: userDb!.id,
    adminToken: admin.accessToken,
    adminUserId: adminDb?.id ?? null,
    userToken: targetLogin.accessToken,
    memoryId: '',
    requestId: '',
  };
}

test('记忆升格结果通知 v1 真栈 L4：A UI 写记忆+申请 → ADMIN UI 批准 → 铃铛「记忆升格已批准」→ 已读 count=0', async ({
  page, browser, request,
}, testInfo) => {
  const ev: Evidence = {
    startedAt: new Date().toISOString(),
    project: testInfo.project.name,
    runTag: `${RUN_TAG}-${slug(testInfo.project.name)}-${Math.random().toString(36).slice(2, 6)}`,
    level: 'L4-browser-real-stack',
    steps: [],
    apiAssertions: {},
    dbAssertions: {},
    migrations: null,
    buildIdentity: readBuildIdentity(),
    employeeId: '',
    employeeName: '',
    versionId: '',
    capabilityKey: '',
    username: USER_NAME,
    userId: 0,
    adminUsername: ADMIN_USER,
    adminUserId: null,
    memoryId: '',
    requestId: '',
    promotedMemoryId: '',
    notificationId: '',
    unreadBefore: -1,
    unreadAfterApprove: -1,
    unreadAfterMarkRead: -1,
    unreadAfterReload: -1,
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

  // ── D0 前置：迁移 225 + 227 + 真 API 就位 ──────────────────────────────────
  const mig = await dbMigrations();
  expect(mig.tableName, '迁移 227 应已在 dev 库创建 user_notification')
    .toMatch(/(?:^|\.)user_notification$/);
  expect(mig.notifications, 'migrations 表应有 UserNotification 记录')
    .toBeGreaterThanOrEqual(1);
  expect(mig.promotions, 'migrations 表应有 MemoryPromotionRequest 记录')
    .toBeGreaterThanOrEqual(1);
  ev.migrations = mig;

  // 多轮复用同一临时用户 A：先清上一视口/变异轮留下的本用户行，保证初始 0 未读。
  const preUser = await dbUserByUsername(USER_NAME);
  expect(preUser, '业务用户 A 应已由 temp-users.mjs 创建').not.toBeNull();
  await resetUserState(preUser!.id);
  const p = await provisionAsAdmin(request, ev, ev.runTag);
  ev.employeeId = p.employeeId;
  ev.employeeName = p.employeeName;
  ev.versionId = p.versionId;
  ev.capabilityKey = p.capabilityKey;
  ev.userId = p.userId;
  ev.adminUserId = p.adminUserId;

  const employeeDb = await dbEmployee(p.employeeId);
  const versionDb = await dbVersion(p.versionId);
  expect(employeeDb?.status, '真 PG 员工应为 published').toBe('published');
  expect(employeeDb?.currentVersionId, '真 PG currentVersion 应为发布版本').toBe(p.versionId);
  expect(versionDb?.status, '真 PG 当前版本应为 published').toBe('published');
  expect(versionDb?.capabilitySet, '版本能力集含验收能力').toContain(p.capabilityKey);
  const grants = await dbGrantRows(p.employeeId, p.userId);
  expect(grants.length, 'D0 A 应有 1 条 active grant').toBe(1);
  expect(grants[0].status, 'D0 grant active').toBe('active');
  const adminDb = await dbUserByUsername(ADMIN_USER);
  expect(adminDb?.role, '临时 ADMIN 角色 admin').toBe('admin');
  expect(adminDb?.isActive, '临时 ADMIN active').toBe(true);
  ev.adminUserId = adminDb?.id ?? null;
  ev.unreadBefore = await unreadCount(request, p.userToken);
  expect(ev.unreadBefore, 'D0 业务用户 A 初始未读数应为 0').toBe(0);
  const notificationsBefore = await dbNotifications(p.userId);
  expect(notificationsBefore.length, 'D0 A 收件箱应为空').toBe(0);
  expect(await dbPromotionCount(p.employeeId), 'D0 升格申请基线 0').toBe(0);
  const memoriesBefore = await dbMemoryRows(p.employeeId);
  expect(memoriesBefore.length, 'D0 记忆基线 0').toBe(0);
  ev.dbAssertions.afterProvision = {
    migrations: mig,
    employee: employeeDb,
    version: versionDb,
    user: await dbUser(p.userId),
    admin: adminDb,
    grants,
    notifications: notificationsBefore,
  };
  log(ev, `D0 ready: employee=${p.employeeId}, user=${p.userId}, unread=${ev.unreadBefore}`);

  // ── D1 A 真 UI：写私人记忆 → 申请升格 ───────────────────────────────────────
  await browserLogin(page, p.username, USER_PASS);
  await page.goto('/workbench');
  await openWorkbenchRailIfNeeded(page);
  await selectEmployee(page, p.employeeName);
  await openMemoryDrawer(page);
  const privateTab = page.getByTestId('employee-memory-tab-private');
  await expect(privateTab, '抽屉应有「私人记忆」页签').toBeVisible({ timeout: 15_000 });
  await expect(privateTab).toContainText(TAB_PRIVATE);
  await expect(page.getByTestId('employee-memory-empty'), 'A 抽屉初始应为空态')
    .toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('employee-memory-empty')).toContainText(EMPTY_PRIVATE);
  await expect(page.getByTestId('employee-memory-empty')).toContainText(ONLY_MINE_TEXT);

  const contentInput = page.getByTestId('employee-memory-content');
  await contentInput.fill(MEMORY_CONTENT);
  const sensitivity = page.getByTestId('employee-memory-sensitivity');
  await expect(sensitivity, '敏感级默认应为内部').toContainText(SENSITIVITY_INTERNAL);
  const created = await submitMemoryFormViaUi(page, p, ev);
  ev.memoryId = created.id;
  p.memoryId = created.id;
  await expect(page.getByTestId('employee-memory-item').first(), '抽屉列表应出现刚写入的内容')
    .toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('employee-memory-item').first())
    .toContainText(MEMORY_CONTENT.slice(0, 20));
  await expect(page.getByTestId('employee-memory-total'), 'D1 total 应为 1')
    .toContainText('共 1 条');
  await expect(page.locator('.ant-message-notice').filter({ hasText: ADDED_TOAST }).first(),
    '新增成功 toast 应为「已记住」').toBeVisible({ timeout: 15_000 });
  await expect(contentInput, '提交成功后表单应清空').toHaveValue('');

  const createdDb = await dbMemoryRows(p.employeeId);
  expect(createdDb.length, 'D1 真 DB 应恰好 1 行记忆').toBe(1);
  expect(createdDb[0].id, 'D1 真 DB 行 id 与创建响应一致').toBe(created.id);
  expect(createdDb[0].scope, 'D1 真 DB scope=private').toBe('private');
  expect(Number(createdDb[0].ownerUserId), 'D1 真 DB owner=A').toBe(p.userId);
  expect(createdDb[0].content, 'D1 真 DB 内容逐字一致').toBe(MEMORY_CONTENT);
  expect(createdDb[0].sensitivity, 'D1 真 DB 敏感级 internal').toBe('internal');
  const createAudits = await dbAuditRows('employee.memory.create', p.employeeId);
  expect(createAudits.length, 'D1 真审计 employee.memory.create 应 1 行').toBe(1);

  const promotion = await applyPromotionViaUi(page, p, ev);
  p.requestId = promotion.id;
  ev.requestId = promotion.id;
  await expect(page.locator('.ant-message-notice').filter({ hasText: PROMOTE_TOAST }).first(),
    '申请成功 toast 应出现').toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('employee-memory-promote-dialog'), '提交成功后弹窗应关闭')
    .toBeHidden({ timeout: 15_000 });
  const pendingDb = await dbPromotionRow(ev.requestId);
  expect(pendingDb?.status, 'D1 真 DB 申请应为 pending').toBe('pending');
  expect(pendingDb?.memoryId, 'D1 memory_id 指向 A 写入的行').toBe(p.memoryId);
  expect(pendingDb?.employeeId, 'D1 employee_id').toBe(p.employeeId);
  expect(pendingDb?.requesterUserId, 'D1 requester 应为 A').toBe(p.userId);
  expect(pendingDb?.teamId, 'D1 team_id 应为默认项目').toBe(DEFAULT_PROJECT_ID);
  expect(pendingDb?.reason, 'D1 reason 逐字一致').toBe(PROMOTE_REASON);
  expect(pendingDb?.decidedAt, 'pending 不应有 decidedAt').toBeNull();
  const requestAudits = await dbAuditRows('employee.memory.promote_request', p.employeeId);
  expect(requestAudits.length, 'D1 真审计 promote_request 应 1 行').toBe(1);
  ev.dbAssertions.afterPromote = { memory: createdDb, request: pendingDb, audits: requestAudits };
  ev.pageTexts.afterPromote = (await page.getByTestId('employee-memory-drawer').innerText())
    .slice(0, 1200);
  log(ev, `D1 done: memory=${ev.memoryId}, request=${ev.requestId} pending`);

  // ── D2 ADMIN 真 UI：员工详情「记忆升格」面板 → 批准 ─────────────────────────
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
    await openPromotionsPanel(adminPage, p.employeeId);
    const panel = adminPage.getByTestId('employee-memory-promotions');
    const row = promotionRow(adminPage, p.username);
    await expect(row, 'ADMIN 面板应出现 A 的 pending 行').toBeVisible({ timeout: 20_000 });
    await expect(row.getByTestId('employee-memory-promotion-preview'))
      .toContainText(MEMORY_CONTENT.slice(0, 20));
    await expect(row.getByTestId('employee-memory-promotion-status'))
      .toContainText(STATUS_PENDING);
    await row.scrollIntoViewIfNeeded();
    await adminPage.waitForTimeout(300);
    ev.pageTexts.adminPending = (await panel.innerText()).slice(0, 1600);
    await shot(adminPage, ev, '2-admin-pending');
    log(ev, 'D2a done: ADMIN 面板 pending 行 A/预览/理由可见');

    const approval = await approveViaUi(adminPage, p, ev);
    expect(approval.status, '批准响应 approved').toBe('approved');
    expect(approval.promotedMemoryId, '批准响应 promotedMemoryId 非空').toBeTruthy();
    ev.promotedMemoryId = approval.promotedMemoryId;
    await expect(row.getByTestId('employee-memory-promotion-status'),
      '面板状态应刷新为「已批准」').toContainText(STATUS_APPROVED, { timeout: 20_000 });
    await expect(adminPage.locator('.ant-message-notice')
      .filter({ hasText: APPROVE_TOAST }).first(), '批准成功 toast 应出现')
      .toBeVisible({ timeout: 15_000 });
    await expect(row.getByTestId('employee-memory-promotion-approve'),
      '已批准行不应再有「批准」按钮').toHaveCount(0);

    const approvedDb = await dbPromotionRow(ev.requestId);
    expect(approvedDb?.status, 'D2 真 DB 申请应为 approved').toBe('approved');
    expect(approvedDb?.decidedBy, 'D2 decidedBy 应为临时 ADMIN').toBe(ADMIN_USER);
    expect(approvedDb?.decisionNote, 'D2 decisionNote 逐字一致').toBe(APPROVE_NOTE);
    expect(approvedDb?.promotedMemoryId, 'D2 promotedMemoryId 与响应一致')
      .toBe(approval.promotedMemoryId);
    const memoryRows = await dbMemoryRows(p.employeeId);
    expect(memoryRows.length, 'D2 真 DB 应 2 行（private + team）').toBe(2);
    const sourceRow = memoryRows.find((r) => r.id === p.memoryId);
    expect(sourceRow?.scope, 'D2 源记忆仍 private').toBe('private');
    const teamRow = memoryRows.find((r) => r.id === approval.promotedMemoryId);
    expect(teamRow, 'D2 真 DB 应存在团队记忆行').toBeTruthy();
    expect(teamRow?.scope, 'D2 团队行 scope=team').toBe('team');
    expect(teamRow?.ownerUserId, 'D2 团队行 owner NULL').toBeNull();
    expect(teamRow?.promotedFrom, 'D2 团队行 promoted_from 指向源记忆').toBe(p.memoryId);
    const approveAudits = await dbAuditRows('employee.memory.promote', p.employeeId);
    expect(approveAudits.length, 'D2 真审计 promote 应 1 行').toBe(1);
    ev.dbAssertions.afterApprove = {
      request: approvedDb, memories: memoryRows, audits: approveAudits,
    };
    log(ev, `D2 done: approved, promotedMemory=${approval.promotedMemoryId}`);

    // ── D2 真 PG + 真 API：升格结果通知副作用 ──────────────────────────────────
    const notifications = await pollUntil(
      () => dbNotifications(p.userId),
      (rows) => rows.length >= 1,
    );
    expect(notifications.length, 'D2 真 PG 应新增 1 条用户通知').toBe(1);
    const notice = notifications[0];
    expect(notice.kind, '通知 kind 应为 employee.memory.promotion.approved')
      .toBe(KIND_APPROVED);
    expect(notice.payload.requestId, 'payload.requestId').toBe(ev.requestId);
    expect(notice.payload.employeeId, 'payload.employeeId').toBe(p.employeeId);
    expect(notice.payload.memoryId, 'payload.memoryId').toBe(p.memoryId);
    expect(notice.payload.promotedMemoryId, 'payload.promotedMemoryId')
      .toBe(approval.promotedMemoryId);
    expect(notice.payload.note, 'payload.note 逐字一致').toBe(APPROVE_NOTE);
    expect(notice.payload.decidedBy, 'payload.decidedBy').toBe(ADMIN_USER);
    expect(notice.readAt, '通知初始 read_at 应为 NULL').toBeNull();
    ev.notificationId = notice.id;
    ev.unreadAfterApprove = await pollUntil(
      () => unreadCount(request, p.userToken),
      (n) => n === 1,
    );
    expect(ev.unreadAfterApprove, 'D2 批准后 A 未读数应为 1').toBe(1);
    const listed = await request.get(`${API_BASE}/api/user-notifications?page=1&pageSize=20`, {
      headers: { Authorization: `Bearer ${p.userToken}` },
    });
    expect(listed.status(), `inbox list: ${await listed.text().catch(() => '')}`).toBe(200);
    const listedBody = await unwrap<{ data: NotificationRowDto[]; total: number }>(listed);
    expect(listedBody.data.some((r) => r.id === notice.id && r.kind === KIND_APPROVED),
      'D2 收件箱 API 应列出该通知').toBe(true);
    ev.apiAssertions.approveNotification = { unread: ev.unreadAfterApprove, list: listedBody };
    ev.dbAssertions.notification = { notifications };
    ev.pageTexts.adminApproved = (await panel.innerText().catch(() => '')).slice(0, 1600);
    log(ev, `D2 done: notification=${notice.id}, kind=${notice.kind}, unread=${ev.unreadAfterApprove}`);
  } finally {
    adminContext.close().catch(() => undefined);
  }

  // ── D3 A 真 UI：刷新 → 铃铛 unread=1 → Dropdown「记忆升格已批准」→ 已读 ──────
  await page.reload();
  await page.getByTestId('notify-bell').waitFor({ timeout: 20_000 });
  const badge = page.getByTestId('notification-unread-badge');
  await expect(badge, 'D3 A 刷新后顶栏铃铛应显示未读 1').toHaveText('1', { timeout: 15_000 });
  await page.getByTestId('notify-bell').click();
  const dropdown = page.getByTestId('notification-dropdown');
  await expect(dropdown, 'D3 铃铛 Dropdown 应打开').toBeVisible({ timeout: 15_000 });
  const item = dropdown.getByTestId('notification-item')
    .filter({ hasText: APPROVED_TITLE }).first();
  await expect(item, 'D3 Dropdown 应逐字显示「记忆升格已批准」').toBeVisible({ timeout: 15_000 });
  await expect(item.getByTestId('notification-item-title'), '通知标题逐字')
    .toContainText(APPROVED_TITLE);
  await expect(item.getByTestId('notification-item-subject'), '通知主体应含员工标识')
    .toContainText(p.employeeId);
  await expect(item.getByTestId('notification-mark-read'), '通知项应有「标记已读」按钮')
    .toBeVisible({ timeout: 10_000 });
  ev.pageTexts.bellDropdown = (await dropdown.innerText()).slice(0, 1600);
  await page.waitForTimeout(700);
  await shot(page, ev, '3-bell-unread-open');
  log(ev, 'D3a done: 铃铛 unread=1，Dropdown 显示「记忆升格已批准」');

  // ── UI-MARK-READ-BEGIN（反假绿变异锚点见 anti-false-green.mjs）──────────────
  await markReadViaUi(page, p, ev);
  // ── UI-MARK-READ-END ──

  await expect(badge, '反假绿锚点：铃铛计数应归零').toBeHidden({ timeout: 15_000 });
  ev.unreadAfterMarkRead = await unreadCount(request, p.userToken);
  expect(ev.unreadAfterMarkRead, '反假绿锚点：标记已读后未读数应为 0').toBe(0);
  const readRows = await pollUntil(
    () => dbNotifications(p.userId),
    (rows) => rows.length === 1 && rows[0].readAt !== null,
  );
  expect(readRows[0]?.readAt, '反假绿锚点：真 PG read_at 应被写入').toBeTruthy();
  ev.pageTexts.afterMarkRead = (await page.locator('body').innerText()).slice(0, 1200);

  // 刷新后仍归零：仅本地隐藏不调 API 的变异会在此处转红。
  await page.reload();
  await page.getByTestId('notify-bell').waitFor({ timeout: 20_000 });
  await expect(page.getByTestId('notification-unread-badge'),
    '反假绿锚点：刷新后铃铛不应显示未读').toBeHidden({ timeout: 15_000 });
  ev.unreadAfterReload = await unreadCount(request, p.userToken);
  expect(ev.unreadAfterReload, '反假绿锚点：刷新后未读数应为 0').toBe(0);
  const reloadRows = await dbNotifications(p.userId);
  expect(reloadRows.length, '刷新后仍只有 1 条通知').toBe(1);
  expect(reloadRows[0].readAt, '刷新后 read_at 仍非 NULL').toBeTruthy();
  ev.dbAssertions.afterMarkRead = { rows: reloadRows };
  log(ev, 'D3b done: 单条已读后计数 0，刷新后仍 0，真 PG read_at 已写入');

  // ── 证据收尾 ─────────────────────────────────────────────────────────────
  ev.gaps.push(
    '本旅程未启动执行器/LLM：只证明 UI 写私人记忆→UI 申请升格→ADMIN UI 批准→'
    + 'user_notification 落库→A 顶栏铃铛「记忆升格已批准」→单条已读后计数 0 且刷新后仍 0；'
    + '不证明真实 LLM 会话、拒绝路径 UI（由 A/C 切片覆盖）、跨浏览器。能力/员工/版本/'
    + 'grant 为真 API 前置创建，业务用户 A 与临时 ADMIN 为库外 bcrypt 一次性账号；'
    + '本切片截图 ≤3/视口（合计 ≤6）。',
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
