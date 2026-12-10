/**
 * 站内通知中心 v1 · 真栈浏览器 L4 旅程（R359 切片 D）。
 * Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis；不启动 LLM/执行器。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium。手工执行：
 *   cd apps/admin-api && npm run build          # dist 需含迁移 227 收件箱 API
 *   # 迁移 227 由 A/lead 在 dev 库应用；本 spec 启动时会断言表存在
 *   set -a; . /tmp/acf-notify-admin.env; set +a  # 临时 ADMIN / 业务用户口令
 *   node artifacts/verification/notification-inbox-v1/browser/temp-users.mjs create
 *   cd apps/admin-web && npx playwright test \
 *     -c scripts/playwright.notification-inbox.config.ts
 *   node .../notification-inbox-v1/browser/temp-users.mjs delete
 *
 * ## 旅程（契约 docs/plan/notification-inbox-v1.md §2.4）
 *   D0 前置：迁移 227 已应用（user_notification 可回读）；临时 ADMIN / 业务用户 A
 *      由库外 bcrypt 脚本创建；真 API 前置能力 → 员工 → 草稿版本 → 发布。
 *   D1 A 真 UI 申请员工授权（发现员工抽屉），行变「待审批」；截图。
 *   D2 ADMIN 真 UI 批准（员工列表 → 授权申请抽屉 → 批准 → 确认）；截图。
 *   D3 真 PG 回读 user_notification：1 行 kind=employee.grant.request.approved、
 *      payload.requestId/employeeId/grantId/decidedBy 正确、read_at IS NULL；
 *      收件箱 API unread-count=1。
 *   D4 A 刷新后顶栏铃铛 UnreadBadge=1 → 点铃铛打开 Dropdown → 看到「授权已批准」
 *      → 点单条「标记已读」→ 计数即刻 0、read_at 非 NULL；刷新后仍 0；截图 ≤3。
 *   双视口 desktop/narrow 各跑一遍；每视口截图 ≤3（合计 ≤6）+ evidence JSON。
 *
 * ## 反假绿（契约 §2.4）
 *   把 D4 的 `markReadViaUi`（真 UI 调用 read API）临时替换为 `markReadLocalHide`
 *   （只把列表项本地 display:none、不调 API），「反假绿锚点：铃铛计数应归零 /
 *   已读响应应带 readAt / 刷新后未读数应为 0」断言必须转红；cp 逐字还原、
 *   sha256 一致后复跑双视口必须 2 passed。产物见 browser/anti-false-green.json。
 *
 * ## 边界
 *   不启动执行器/LLM：只证明 UI 申请→UI 批准→通知落库→铃铛可见→单条已读计数归零；
 *   不证明真实 LLM 会话、拒绝路径 UI（由 A/C 切片覆盖）、跨浏览器。
 */
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  expect,
  test,
  type Page,
  type Locator,
  type APIRequestContext,
} from "@playwright/test";

const API_BASE = process.env.ACF_API_BASE ?? "http://127.0.0.1:3124";
const WEB_BASE = process.env.ACF_WEB_BASE ?? "http://127.0.0.1:5191";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(
      `${name} is required for real-stack L4 (see temp-users.mjs)`,
    );
  return value;
}
// 临时 ADMIN / 业务用户 A 由 temp-users.mjs 库外 bcrypt 创建，口令不写进仓库。
const ADMIN_USER = requiredEnv("ACF_NOTIFY_ADMIN_USERNAME");
const ADMIN_PASS = requiredEnv("ACF_NOTIFY_ADMIN_PASSWORD");
const USER_NAME = requiredEnv("ACF_NOTIFY_USER_USERNAME");
const USER_PASS = requiredEnv("ACF_NOTIFY_USER_PASSWORD");
const APPLY_REASON = "R359 真栈验收：入职需要开通该员工（browser L4）";
const APPROVE_NOTE = "R359 真栈验收：批准开通";
const APPROVED_TITLE = "授权已批准";
const KIND_APPROVED = "employee.grant.request.approved";

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(E2E_DIR, "..", "..", "..");
const API_DIR = join(REPO_ROOT, "apps", "admin-api");
const SHOT_DIR = join(
  REPO_ROOT,
  "artifacts",
  "verification",
  "notification-inbox-v1",
  "browser",
);
const RUN_TAG =
  process.env.ACF_NOTIFY_RUN_TAG ??
  `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

// ── 真 UI 文案 ────────────────────────────────────────────────────────────────
const STATE_NONE = "可申请";
const STATE_PENDING = "待审批";
const APPLY_TOAST = "申请已提交，等待管理员审批";
const ADMIN_TRIGGER = "授权申请";
const APPROVED_TOAST = "授权申请已批准";

// ── 真 PG 只读断言（连接参数取根 .env；host 固定 127.0.0.1）────────────────────
const requireFromApi = createRequire(join(API_DIR, "package.json"));
interface PgClientLike {
  connect(): Promise<void>;
  query(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<void>;
}
const { Client: PgClient } = requireFromApi("pg") as {
  Client: new (cfg: Record<string, unknown>) => PgClientLike;
};
function readEnvValue(file: string, key: string): string | undefined {
  try {
    const line = readFileSync(file, "utf8")
      .split(/\r?\n/)
      .find((row) => row.startsWith(`${key}=`));
    return line ? line.slice(key.length + 1).trim() : undefined;
  } catch {
    return undefined;
  }
}
const ROOT_ENV = join(REPO_ROOT, ".env");
const DB_CONFIG = {
  host: process.env.ACF_DB_HOST ?? "127.0.0.1",
  port: Number(process.env.ACF_DB_PORT ?? 5432),
  user:
    process.env.DB_USERNAME ??
    readEnvValue(ROOT_ENV, "DB_USERNAME") ??
    "autoflow",
  password:
    process.env.DB_PASSWORD ?? readEnvValue(ROOT_ENV, "DB_PASSWORD") ?? "",
  database:
    process.env.DB_DATABASE ??
    readEnvValue(ROOT_ENV, "DB_DATABASE") ??
    "autoflow",
};
async function dbQuery<T = Record<string, unknown>>(
  sql: string,
  values: unknown[] = [],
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
}
interface DbGrantRequestRow {
  id: string;
  employeeId: string;
  userId: number;
  status: string;
  reason: string | null;
  decidedBy: string | null;
  grantId: string | null;
}
interface DbAuditRow {
  id: number;
  action: string;
  resourceId: string | null;
  detail: Record<string, unknown> | null;
  username: string | null;
}
interface DbNotificationRow {
  id: string;
  kind: string;
  payload: Record<string, unknown>;
  readAt: Date | string | null;
  createdAt: Date | string;
}
interface Migration227Row {
  tableName: string | null;
  migrations: number;
}

async function dbMigration227(): Promise<Migration227Row> {
  return (
    (
      await dbQuery<Migration227Row>(
        `SELECT to_regclass('public.user_notification')::text AS "tableName",
            (SELECT count(*) FROM migrations
              WHERE name = 'CreateUserNotification1790000000227')::int AS "migrations"`,
      )
    )[0] ?? { tableName: null, migrations: 0 }
  );
}
async function dbEmployee(employeeId: string): Promise<DbEmployeeRow | null> {
  return (
    (
      await dbQuery<DbEmployeeRow>(
        `SELECT "id", "name", "status", "current_version_id" AS "currentVersionId"
       FROM "employee" WHERE "id" = $1`,
        [employeeId],
      )
    )[0] ?? null
  );
}
async function dbVersion(versionId: string): Promise<DbVersionRow | null> {
  return (
    (
      await dbQuery<DbVersionRow>(
        `SELECT "id", "status", "capability_set" AS "capabilitySet"
       FROM "employee_version" WHERE "id" = $1`,
        [versionId],
      )
    )[0] ?? null
  );
}
async function dbUser(userId: number): Promise<DbUserRow | null> {
  return (
    (
      await dbQuery<DbUserRow>(
        `SELECT "id", "username", "role", "isActive" FROM "users" WHERE "id" = $1`,
        [userId],
      )
    )[0] ?? null
  );
}
async function dbUserByUsername(username: string): Promise<DbUserRow | null> {
  return (
    (
      await dbQuery<DbUserRow>(
        `SELECT "id", "username", "role", "isActive" FROM "users" WHERE "username" = $1`,
        [username],
      )
    )[0] ?? null
  );
}
async function dbGrantRows(
  employeeId: string,
  userId: number,
): Promise<DbGrantRow[]> {
  return dbQuery<DbGrantRow>(
    `SELECT "id", "employee_id" AS "employeeId", "user_id" AS "userId", "status",
            "granted_by" AS "grantedBy"
       FROM "employee_grant"
      WHERE "employee_id" = $1 AND "user_id" = $2`,
    [employeeId, userId],
  );
}
async function dbGrantRequest(
  requestId: string,
): Promise<DbGrantRequestRow | null> {
  return (
    (
      await dbQuery<DbGrantRequestRow>(
        `SELECT "id", "employee_id" AS "employeeId", "user_id" AS "userId", "status",
            "reason", "decided_by" AS "decidedBy", "grant_id" AS "grantId"
       FROM "employee_grant_request" WHERE "id" = $1`,
        [requestId],
      )
    )[0] ?? null
  );
}
async function dbAuditRows(
  action: string,
  resourceId: string,
): Promise<DbAuditRow[]> {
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
      ORDER BY "created_at" DESC, "id" DESC`,
    [userId],
  );
}
/** 同一临时业务用户A会被 desktop/narrow/反假绿多轮复用：每轮前清空本轮拥有行。 */
async function resetUserState(userId: number): Promise<void> {
  await dbQuery(`DELETE FROM "user_notification" WHERE "user_id" = $1`, [
    userId,
  ]);
  await dbQuery(`DELETE FROM "employee_grant_request" WHERE "user_id" = $1`, [
    userId,
  ]);
  await dbQuery(`DELETE FROM "employee_grant" WHERE "user_id" = $1`, [userId]);
}

// ── 证据 ────────────────────────────────────────────────────────────────────
interface GrantRequestResponseDto {
  id: string;
  status: "pending" | "approved" | "rejected";
  grantId?: string;
  decidedAt?: string;
}
interface DirectoryItemDto {
  employeeId: string;
  name: string;
  grantState: "granted" | "pending" | "none";
  pendingRequestId: string | null;
}
interface DirectoryListDto {
  data: DirectoryItemDto[];
  total: number;
  page: number;
  pageSize: number;
}
interface NotificationRowDto {
  id: string;
  kind: string;
  payload: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
}
interface Evidence {
  startedAt: string;
  finishedAt?: string;
  project: string;
  runTag: string;
  level: "L4-browser-real-stack";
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
  requestId: string;
  grantId: string;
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
  console.log(`[notification-inbox-v1] ${msg}`);
}
function slug(project: string): string {
  return project.includes("narrow") ? "narrow" : "desktop";
}
async function unwrap<T = unknown>(resp: {
  json(): Promise<unknown>;
}): Promise<T> {
  const body = await resp.json().catch(() => ({}));
  return ((body as { data?: unknown })?.data ?? body) as T;
}
async function apiLogin(
  request: APIRequestContext,
  username: string,
  password: string,
) {
  const resp = await request.post(`${API_BASE}/api/auth/login`, {
    data: { username, password },
  });
  expect(
    [200, 201],
    `login ${username} status: ${await resp.text().catch(() => "")}`,
  ).toContain(resp.status());
  const data = await unwrap<{
    accessToken: string;
    user?: { id: number; role: string };
  }>(resp);
  expect(data.accessToken, "login must return accessToken").toBeTruthy();
  return data;
}
async function browserLogin(page: Page, username: string, password: string) {
  await page.goto("/login");
  await page.locator('input[autocomplete="username"]').fill(username);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page
    .locator('form button[type="submit"], button[type="submit"]')
    .click();
  await page.waitForURL(/\/workbench(?:\?|$)/, { timeout: 20_000 });
}
async function shot(page: Page, ev: Evidence, name: string, fullPage = true) {
  mkdirSync(SHOT_DIR, { recursive: true });
  const file = join(SHOT_DIR, `${slug(ev.project)}-${name}.png`);
  // antd Dropdown 是 portal 浮层：fullPage 截图会重排视口导致浮层不入镜，
  // 铃铛/Dropdown 这张必须用视口截图。
  await page.screenshot({ path: file, fullPage, animations: "disabled" });
  ev.screenshots.push(file);
}
async function unreadCount(
  request: APIRequestContext,
  token: string,
): Promise<number> {
  const resp = await request.get(
    `${API_BASE}/api/user-notifications/unread-count`,
    {
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  expect(
    resp.status(),
    `unread-count: ${await resp.text().catch(() => "")}`,
  ).toBe(200);
  const data = await unwrap<{ count: number }>(resp);
  expect(typeof data.count, "unread-count.count 应为 number").toBe("number");
  return data.count;
}
async function adminSummary(
  request: APIRequestContext,
  token: string,
): Promise<number> {
  const resp = await request.get(
    `${API_BASE}/api/employee-grant-requests/summary`,
    {
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  expect(resp.status(), `summary: ${await resp.text().catch(() => "")}`).toBe(
    200,
  );
  const data = await unwrap<{ pending: number }>(resp);
  return data.pending;
}
async function directoryItem(
  request: APIRequestContext,
  token: string,
  employeeId: string,
): Promise<DirectoryItemDto | null> {
  for (let page = 1; page <= 10; page += 1) {
    const resp = await request.get(
      `${API_BASE}/api/employee-desk/directory?page=${page}&pageSize=100`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(
      resp.status(),
      `directory page ${page}: ${await resp.text().catch(() => "")}`,
    ).toBe(200);
    const list = await unwrap<DirectoryListDto>(resp);
    const found = list.data.find((row) => row.employeeId === employeeId);
    if (found) return found;
    if (!list.data.length || page * list.pageSize >= list.total) break;
  }
  return null;
}

// ── 工作台 / 发现员工抽屉 ────────────────────────────────────────────────────
async function openWorkbenchRailIfNeeded(page: Page) {
  await page.getByTestId("workbench-shell").waitFor({ timeout: 20_000 });
  const railToggle = page.getByTestId("workbench-rail-toggle");
  if (await railToggle.isVisible().catch(() => false)) {
    await railToggle.click();
    await page.waitForTimeout(300);
  }
}
async function openDiscoverDrawer(page: Page) {
  await openWorkbenchRailIfNeeded(page);
  const trigger = page.getByTestId("workbench-employee-discover");
  await expect(trigger, "工作台应出现「发现员工」入口").toBeVisible({
    timeout: 20_000,
  });
  await trigger.click();
  await expect(
    page.getByTestId("employee-directory-drawer"),
    "发现员工抽屉应打开",
  ).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);
}
function directoryRow(page: Page, employeeName: string): Locator {
  return page
    .getByTestId("employee-directory-row")
    .filter({ hasText: employeeName })
    .first();
}
async function ensureDirectoryRow(
  page: Page,
  employeeName: string,
): Promise<Locator> {
  await expect(page.getByTestId("employee-directory-loading"))
    .toBeHidden({ timeout: 15_000 })
    .catch(() => undefined);
  const row = directoryRow(page, employeeName);
  const loadMore = page.getByTestId("employee-directory-load-more");
  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (await row.count()) {
      if (await row.isVisible().catch(() => false)) return row;
    }
    if (!(await loadMore.isVisible().catch(() => false))) break;
    const next = page.waitForResponse(
      (r) =>
        r.url().includes("/api/employee-desk/directory") && r.status() === 200,
      { timeout: 15_000 },
    );
    await loadMore.click();
    await next.catch(() => undefined);
    await page.waitForTimeout(150);
  }
  await expect(row, `发现员工抽屉应包含 ${employeeName}`).toBeVisible({
    timeout: 20_000,
  });
  return row;
}
async function applyViaDirectory(
  page: Page,
  employeeId: string,
  employeeName: string,
  ev: Evidence,
): Promise<GrantRequestResponseDto> {
  const row = await ensureDirectoryRow(page, employeeName);
  await expect(row, `发现员工抽屉应包含 ${employeeName}`).toBeVisible({
    timeout: 20_000,
  });
  const status = row.getByTestId("employee-directory-status");
  await expect(status, "申请前目录行状态应为可申请").toHaveAttribute(
    "data-grant-state",
    "none",
  );
  await expect(status).toContainText(STATE_NONE);
  const apply = row.getByTestId("employee-directory-apply");
  await expect(apply, "可申请行应有「申请开通」按钮").toBeVisible({
    timeout: 10_000,
  });
  await apply.click();

  const reason = page.getByTestId("employee-directory-reason");
  await expect(reason, "申请理由输入框应出现").toBeVisible({ timeout: 10_000 });
  await reason.fill(APPLY_REASON);
  const postRequest = page.waitForResponse(
    (r) =>
      r.url().includes(`/api/employee-desk/${employeeId}/access-requests`) &&
      r.request().method() === "POST",
    { timeout: 30_000 },
  );
  await page.getByTestId("employee-directory-apply-confirm").click();
  const resp = await postRequest;
  expect(
    resp.status(),
    `UI 提交申请应 201：${await resp.text().catch(() => "")}`,
  ).toBe(201);
  const body = await unwrap<GrantRequestResponseDto>(resp);
  expect(body.status, "申请响应 status").toBe("pending");
  expect(body.id, "申请响应应带 request id").toBeTruthy();
  const posted = JSON.parse(resp.request().postData() ?? "{}") as {
    reason?: string;
  };
  expect(posted.reason, "POST 载荷 reason 必须等于抽屉输入").toBe(APPLY_REASON);
  ev.apiAssertions.apply = {
    employeeId,
    status: resp.status(),
    request: posted,
    response: body,
  };
  const toast = page
    .locator(".ant-message-notice")
    .filter({ hasText: APPLY_TOAST })
    .first();
  await expect(toast, "申请成功 toast 应出现").toBeVisible({ timeout: 15_000 });
  const rowAfter = await ensureDirectoryRow(page, employeeName);
  const statusAfter = rowAfter.getByTestId("employee-directory-status");
  await expect(statusAfter, "申请成功后行状态应变「待审批」").toHaveAttribute(
    "data-grant-state",
    "pending",
    { timeout: 15_000 },
  );
  await expect(statusAfter).toContainText(STATE_PENDING);
  return body;
}

// ── ADMIN 员工列表 / 授权申请抽屉 ─────────────────────────────────────────────
async function openGrantRequestsDrawer(page: Page) {
  await page.goto("/employees");
  const trigger = page.getByTestId("employee-grant-requests-trigger");
  await expect(trigger, "员工列表页应有「授权申请」入口").toBeVisible({
    timeout: 20_000,
  });
  await expect(trigger).toContainText(ADMIN_TRIGGER);
  const ready = page.waitForResponse(
    (r) =>
      r.url().includes("/api/employee-grant-requests") && r.status() === 200,
    { timeout: 20_000 },
  );
  await trigger.click();
  await ready.catch(() => undefined);
  await expect(
    page.getByTestId("employee-grant-requests-drawer"),
    "授权申请抽屉应打开",
  ).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);
}
function grantRequestRow(
  page: Page,
  employeeName: string,
  username: string,
): Locator {
  return page
    .getByTestId("grant-request-row")
    .filter({ hasText: employeeName })
    .filter({ hasText: username })
    .first();
}
async function clickDecisionConfirm(modal: Locator, label: string) {
  const byTestId = modal.getByTestId("grant-request-confirm-ok");
  if (await byTestId.count()) {
    await byTestId.first().click();
    return;
  }
  const primary = modal.locator(".ant-btn-primary");
  if (await primary.count()) {
    await primary.first().click();
    return;
  }
  await modal.getByRole("button", { name: label }).click();
}
async function approveRequestViaUi(
  page: Page,
  p: Provisioned,
  ev: Evidence,
): Promise<GrantRequestResponseDto> {
  const row = grantRequestRow(page, p.employeeName, p.username);
  await expect(row, "ADMIN 抽屉应出现 A 对 E1 的 pending 行").toBeVisible({
    timeout: 20_000,
  });
  await expect(row).toHaveAttribute("data-status", "pending");
  await expect(row.getByTestId("grant-request-employee")).toContainText(
    p.employeeName,
  );
  await expect(row.getByTestId("grant-request-applicant")).toContainText(
    p.username,
  );
  await expect(row.getByTestId("grant-request-reason")).toContainText(
    APPLY_REASON,
  );
  const approve = row.locator('[data-testid^="grant-request-approve"]').first();
  await expect(approve, "pending 行应有「批准」按钮").toBeVisible({
    timeout: 10_000,
  });
  await approve.click();
  const modal = page
    .locator(".ant-modal:visible")
    .filter({ has: page.getByTestId("grant-request-decision-modal") })
    .first();
  await expect(modal, "批准确认弹窗应打开").toBeVisible({ timeout: 15_000 });
  await modal.getByTestId("grant-request-note").fill(APPROVE_NOTE);
  const postApprove = page.waitForResponse(
    (r) =>
      r.url().includes(`/api/employee-grant-requests/${p.requestId}/approve`) &&
      r.request().method() === "POST",
    { timeout: 30_000 },
  );
  await clickDecisionConfirm(modal, "批准");
  const resp = await postApprove;
  expect(
    [200, 201],
    `UI 批准应成功：${await resp.text().catch(() => "")}`,
  ).toContain(resp.status());
  const body = await unwrap<GrantRequestResponseDto>(resp);
  expect(body.status, "批准响应 status").toBe("approved");
  expect(body.grantId, "批准响应应带 grantId").toBeTruthy();
  ev.apiAssertions.approve = { status: resp.status(), response: body };
  return body;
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
  requestId: string;
}

/** D0：真 API 前置（能力 → 员工 → 草稿版本 → 发布）+ 库外临时业务用户登录。 */
async function provisionAsAdmin(
  request: APIRequestContext,
  ev: Evidence,
  suffix: string,
): Promise<Provisioned> {
  const admin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
  const hdr = { Authorization: `Bearer ${admin.accessToken}` };
  const label = slug(ev.project);
  const prefix = `ntin-${label}-${suffix}`;
  const employeeName = `${prefix}-emp`;
  const capabilityKey = `notifyinbox.${label}.${suffix}`;

  const capResp = await request.post(`${API_BASE}/api/capabilities`, {
    headers: hdr,
    data: {
      key: capabilityKey,
      kind: "skill",
      label: "通知中心验收只读能力",
      visibility: "global",
      manifest: { name: capabilityKey, description: "R359 真栈验收能力" },
    },
  });
  expect(
    capResp.status(),
    `create capability: ${await capResp.text().catch(() => "")}`,
  ).toBe(201);
  const empResp = await request.post(`${API_BASE}/api/employees`, {
    headers: hdr,
    data: { name: employeeName, title: "通知中心验收工位" },
  });
  expect(
    empResp.status(),
    `create employee: ${await empResp.text().catch(() => "")}`,
  ).toBe(201);
  const employee = await unwrap<{ id: string }>(empResp);
  log(ev, `employee ready: ${employee.id} (${employeeName})`);

  const draftResp = await request.post(
    `${API_BASE}/api/employees/${employee.id}/versions`,
    {
      headers: hdr,
      data: {
        personaPrompt: "[r359] 你是通知中心验收员工，只做只读能力演示。",
        capabilitySet: [capabilityKey],
        changelog: "R359 通知中心真栈验收初版",
      },
    },
  );
  expect(
    draftResp.status(),
    `create draft: ${await draftResp.text().catch(() => "")}`,
  ).toBe(201);
  const draft = await unwrap<{ id: string }>(draftResp);
  const pubResp = await request.post(
    `${API_BASE}/api/employees/${employee.id}/versions/${draft.id}/publish`,
    { headers: hdr, data: { changelog: "R359 通知中心真栈验收发布" } },
  );
  expect(
    pubResp.status(),
    `publish: ${await pubResp.text().catch(() => "")}`,
  ).toBe(201);
  const published = await unwrap<{ id: string; status: string }>(pubResp);
  expect(published.status).toBe("published");
  log(ev, `version published: ${published.id}`);

  // 业务用户 A 由 temp-users.mjs 库外 bcrypt 创建：这里只回读 + 登录。
  const userDb = await dbUserByUsername(USER_NAME);
  expect(userDb, "业务用户 A 应由 temp-users.mjs 预创建").not.toBeNull();
  expect(userDb?.role, "业务用户 A 角色 user").toBe("user");
  expect(userDb?.isActive, "业务用户 A active").toBe(true);
  const targetLogin = await apiLogin(request, USER_NAME, USER_PASS);
  const adminDb = await dbUserByUsername(ADMIN_USER);
  expect(adminDb?.role, "临时 ADMIN 角色 admin").toBe("admin");
  expect(adminDb?.isActive, "临时 ADMIN active").toBe(true);
  ev.apiAssertions.provision = {
    employeeId: employee.id,
    employeeName,
    versionId: published.id,
    capabilityKey,
    username: USER_NAME,
    userId: userDb!.id,
    adminUsername: ADMIN_USER,
    adminUserId: adminDb?.id ?? null,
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
    requestId: "",
  };
}

/** D4 正常路径：真 UI 点单条「标记已读」，调用 read API。 */
async function markReadViaUi(
  page: Page,
  _p: Provisioned,
  ev: Evidence,
): Promise<void> {
  // B 切片：顶栏唯一新铃保留旧 testid=notify-bell（button），外层 span 为
  // notification-bell；点 button 本身最稳，不用点包裹元素。
  const bell = page.getByTestId("notify-bell");
  await expect(
    page.getByTestId("notification-bell"),
    "通知铃包裹槽位应渲染",
  ).toBeVisible({
    timeout: 15_000,
  });
  await expect(bell, "顶栏通知铃应渲染").toBeVisible({ timeout: 15_000 });
  // D4 调用前 Dropdown 已打开（截图时），再点铃会 toggle 关闭；只在未打开时点。
  const dropdown = page.getByTestId("notification-dropdown");
  if (!(await dropdown.isVisible().catch(() => false))) await bell.click();
  await expect(dropdown, "通知 Dropdown 应打开").toBeVisible({
    timeout: 15_000,
  });
  const item = dropdown
    .getByTestId("notification-item")
    .filter({ hasText: APPROVED_TITLE })
    .first();
  await expect(item, "Dropdown 应包含「授权已批准」通知").toBeVisible({
    timeout: 15_000,
  });
  const postRead = page.waitForResponse(
    (r) =>
      /\/api\/user-notifications\/[^/]+\/read(?:\?|$)/.test(r.url()) &&
      r.request().method() === "POST",
    { timeout: 30_000 },
  );
  await item.getByTestId("notification-mark-read").click();
  const resp = await postRead;
  expect(
    [200, 201],
    `单条已读 API 应成功：${await resp.text().catch(() => "")}`,
  ).toContain(resp.status());
  const body = await unwrap<{ id: string; readAt: string | null }>(resp);
  expect(body.readAt, "反假绿锚点：已读响应应带 readAt").toBeTruthy();
  ev.apiAssertions.markRead = { status: resp.status(), response: body };
  log(ev, `D4 mark-read via UI: id=${body.id}, readAt=${body.readAt}`);
}

/** 反假绿变异锚点：正常路径绝不调用这个函数。 */
export async function markReadLocalHide(
  page: Page,
  _p: Provisioned,
  ev: Evidence,
): Promise<void> {
  await page.evaluate(() => {
    const item = document.querySelector('[data-testid="notification-item"]');
    if (item instanceof HTMLElement) item.style.display = "none";
  });
  log(ev, "ANTI-FALSE-GREEN MUTANT: 仅本地隐藏通知项，不调用 read API");
}

test("站内通知中心 v1 真栈 L4：A UI 申请 → ADMIN UI 批准 → 铃铛 unread=1 → 打开 → 标记已读 count=0", async ({
  page,
  browser,
  request,
}, testInfo) => {
  const ev: Evidence = {
    startedAt: new Date().toISOString(),
    project: testInfo.project.name,
    runTag: `${RUN_TAG}-${slug(testInfo.project.name)}-${Math.random().toString(36).slice(2, 6)}`,
    level: "L4-browser-real-stack",
    steps: [],
    apiAssertions: {},
    dbAssertions: {},
    employeeId: "",
    employeeName: "",
    versionId: "",
    capabilityKey: "",
    username: USER_NAME,
    userId: 0,
    adminUsername: ADMIN_USER,
    adminUserId: null,
    requestId: "",
    grantId: "",
    notificationId: "",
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
  page.on("pageerror", (e) => pageErrors.push(e));
  await page.addInitScript(() => {
    localStorage.setItem("autoflow-lang", "zh");
  });

  // ── D0 前置：迁移 227 + 真 API 就位 ────────────────────────────────────────
  const mig = await dbMigration227();
  expect(mig.tableName, "迁移 227 应已在 dev 库创建 user_notification").toMatch(
    /(?:^|\.)user_notification$/,
  );
  expect(mig.migrations, "migrations 表应有 227 记录").toBeGreaterThanOrEqual(
    1,
  );
  const p = await provisionAsAdmin(request, ev, ev.runTag);
  ev.employeeId = p.employeeId;
  ev.employeeName = p.employeeName;
  ev.versionId = p.versionId;
  ev.capabilityKey = p.capabilityKey;
  ev.userId = p.userId;
  ev.adminUserId = p.adminUserId;

  // 多轮复用同一临时用户：先清掉上一视口/变异轮留下的本用户行，保证初始 0 未读。
  await resetUserState(p.userId);
  const employeeDb = await dbEmployee(p.employeeId);
  const versionDb = await dbVersion(p.versionId);
  expect(employeeDb?.status, "真 PG 员工应为 published").toBe("published");
  expect(
    employeeDb?.currentVersionId,
    "真 PG currentVersion 应为发布版本",
  ).toBe(p.versionId);
  expect(versionDb?.status, "真 PG 当前版本应为 published").toBe("published");
  expect(versionDb?.capabilitySet, "版本能力集含验收能力").toContain(
    p.capabilityKey,
  );
  const grantBefore = await dbGrantRows(p.employeeId, p.userId);
  expect(grantBefore.length, "D0 A 不应有 grant").toBe(0);
  const dirBefore = await directoryItem(request, p.userToken, p.employeeId);
  expect(dirBefore?.grantState, "D0 目录 grantState 应为 none").toBe("none");
  ev.unreadBefore = await unreadCount(request, p.userToken);
  expect(ev.unreadBefore, "D0 业务用户 A 初始未读数应为 0").toBe(0);
  const notificationsBefore = await dbNotifications(p.userId);
  expect(notificationsBefore.length, "D0 A 收件箱应为空").toBe(0);
  ev.dbAssertions.afterProvision = {
    migration227: mig,
    employee: employeeDb,
    version: versionDb,
    user: await dbUser(p.userId),
    admin: await dbUserByUsername(ADMIN_USER),
    grants: grantBefore,
    notifications: notificationsBefore,
  };
  log(
    ev,
    `D0 ready: employee=${p.employeeId}, user=${p.userId}, unread=${ev.unreadBefore}`,
  );

  // ── D1 A 真 UI：登录 → 工作台 → 发现员工 → 申请 ─────────────────────────────
  await browserLogin(page, p.username, USER_PASS);
  await page.goto("/workbench");
  await openDiscoverDrawer(page);
  const e1Row = await ensureDirectoryRow(page, p.employeeName);
  await expect(
    e1Row.getByTestId("employee-directory-status"),
    "E1 初始应为可申请",
  ).toHaveAttribute("data-grant-state", "none");
  const applied = await applyViaDirectory(
    page,
    p.employeeId,
    p.employeeName,
    ev,
  );
  p.requestId = applied.id;
  ev.requestId = applied.id;
  const pendingDb = await dbGrantRequest(applied.id);
  expect(pendingDb?.status, "D1 真 DB 申请应为 pending").toBe("pending");
  expect(pendingDb?.reason, "D1 真 DB reason 逐字一致").toBe(APPLY_REASON);
  const createAudits = await dbAuditRows(
    "employee.grant.request.create",
    applied.id,
  );
  expect(createAudits.length, "D1 真审计 create 应 1 行").toBe(1);
  const dirE1 = await directoryItem(request, p.userToken, p.employeeId);
  expect(dirE1?.grantState, "D1 目录 E1 grantState 应为 pending").toBe(
    "pending",
  );
  ev.dbAssertions.afterApply = {
    request: pendingDb,
    audit: createAudits,
    directory: dirE1,
  };
  await (
    await ensureDirectoryRow(page, p.employeeName)
  ).scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot(page, ev, "1-directory-pending");
  log(ev, "D1 done: A 从发现员工提交申请，行变待审批 + toast");

  // ── D2 ADMIN 真 UI：员工列表 → 授权申请抽屉 → 批准 ───────────────────────────
  const adminContext = await browser.newContext({
    baseURL: WEB_BASE,
    viewport: page.viewportSize() ?? undefined,
  });
  const adminPage = await adminContext.newPage();
  const adminPageErrors: Error[] = [];
  adminPage.on("pageerror", (e) => adminPageErrors.push(e));
  try {
    await adminPage.addInitScript(() => {
      localStorage.setItem("autoflow-lang", "zh");
    });
    await browserLogin(adminPage, ADMIN_USER, ADMIN_PASS);
    await openGrantRequestsDrawer(adminPage);
    const trigger = adminPage.getByTestId("employee-grant-requests-trigger");
    await expect(trigger, "A 申请后授权申请角标应显示非 0").toContainText(
      /授权申请 \(\d+\)/,
    );
    const adminRow = grantRequestRow(adminPage, p.employeeName, p.username);
    await expect(adminRow, "ADMIN 抽屉应出现 pending 行").toBeVisible({
      timeout: 20_000,
    });
    await expect(adminRow).toHaveAttribute("data-status", "pending");
    await expect(adminRow.getByTestId("grant-request-reason")).toContainText(
      APPLY_REASON,
    );
    ev.pageTexts.adminPending = (
      await adminPage.getByTestId("employee-grant-requests-drawer").innerText()
    ).slice(0, 1600);
    await shot(adminPage, ev, "2-admin-pending");
    log(ev, "D2a done: ADMIN 抽屉 pending 行 A/E1/理由可见");

    const summaryAfterApply = await adminSummary(request, p.adminToken);
    expect(
      summaryAfterApply,
      "A 申请后 summary.pending 至少 +1",
    ).toBeGreaterThanOrEqual(1);
    const approval = await approveRequestViaUi(adminPage, p, ev);
    expect(approval.status, "批准响应 approved").toBe("approved");
    expect(approval.grantId, "批准响应 grantId 非空").toBeTruthy();
    ev.grantId = approval.grantId ?? "";
    await expect(
      adminPage
        .locator(".ant-message-notice")
        .filter({ hasText: APPROVED_TOAST })
        .first(),
      "批准成功 toast 应出现",
    ).toBeVisible({ timeout: 15_000 });
    await expect(adminRow, "pending 行批准后应消失").toBeHidden({
      timeout: 20_000,
    });

    // ── D3 真 PG + 真 API：通知副作用 ─────────────────────────────────────────
    const approvedDb = await dbGrantRequest(ev.requestId);
    expect(approvedDb?.status, "D3 真 DB 申请应为 approved").toBe("approved");
    expect(approvedDb?.grantId, "D3 申请 grantId 与响应一致").toBe(
      approval.grantId,
    );
    const grantsAfterApprove = await dbGrantRows(p.employeeId, p.userId);
    expect(grantsAfterApprove.length, "D3 真 DB 应新增 1 条 grant").toBe(1);
    expect(grantsAfterApprove[0].status, "D3 真 DB grant 应 active").toBe(
      "active",
    );
    const approveAudits = await dbAuditRows(
      "employee.grant.request.approve",
      ev.requestId,
    );
    expect(approveAudits.length, "D3 真审计 approve 应 1 行").toBe(1);
    const notifications = await pollUntil(
      () => dbNotifications(p.userId),
      (rows) => rows.length >= 1,
    );
    expect(notifications.length, "D3 真 PG 应新增 1 条用户通知").toBe(1);
    const notice = notifications[0];
    expect(notice.kind, "通知 kind 应为 approved").toBe(KIND_APPROVED);
    expect(notice.payload.requestId, "payload.requestId").toBe(ev.requestId);
    expect(notice.payload.employeeId, "payload.employeeId").toBe(p.employeeId);
    expect(notice.payload.grantId, "payload.grantId").toBe(approval.grantId);
    expect(notice.payload.decidedBy, "payload.decidedBy").toBe(ADMIN_USER);
    expect(notice.readAt, "通知初始 read_at 应为 NULL").toBeNull();
    ev.notificationId = notice.id;
    ev.unreadAfterApprove = await pollUntil(
      () => unreadCount(request, p.userToken),
      (n) => n === 1,
    );
    expect(ev.unreadAfterApprove, "D3 批准后 A 未读数应为 1").toBe(1);
    const listed = await request.get(
      `${API_BASE}/api/user-notifications?page=1&pageSize=20`,
      {
        headers: { Authorization: `Bearer ${p.userToken}` },
      },
    );
    expect(
      listed.status(),
      `inbox list: ${await listed.text().catch(() => "")}`,
    ).toBe(200);
    const listedBody = await unwrap<{
      data: NotificationRowDto[];
      total: number;
    }>(listed);
    expect(
      listedBody.data.some(
        (row) => row.id === notice.id && row.kind === KIND_APPROVED,
      ),
      "D3 收件箱 API 应列出该通知",
    ).toBe(true);
    ev.apiAssertions.approveNotification = {
      unread: ev.unreadAfterApprove,
      list: listedBody,
    };
    ev.dbAssertions.afterApprove = {
      request: approvedDb,
      grants: grantsAfterApprove,
      audit: approveAudits,
      notifications,
    };
    ev.pageTexts.adminApproved = (
      await adminPage
        .getByTestId("employee-grant-requests-drawer")
        .innerText()
        .catch(() => "")
    ).slice(0, 1600);
    log(
      ev,
      `D3 done: notification=${notice.id}, kind=${notice.kind}, unread=${ev.unreadAfterApprove}`,
    );
  } finally {
    await adminContext.close().catch(() => undefined);
  }

  // ── D4 A 真 UI：刷新 → 铃铛 unread=1 → Dropdown →「授权已批准」→ 已读 ────────
  await page.reload();
  await page.getByTestId("notify-bell").waitFor({ timeout: 20_000 });
  const badge = page.getByTestId("notification-unread-badge");
  await expect(badge, "D4 A 刷新后顶栏铃铛应显示未读 1").toHaveText("1", {
    timeout: 15_000,
  });
  await page.getByTestId("notify-bell").click();
  const dropdown = page.getByTestId("notification-dropdown");
  await expect(dropdown, "D4 铃铛 Dropdown 应打开").toBeVisible({
    timeout: 15_000,
  });
  const item = dropdown
    .getByTestId("notification-item")
    .filter({ hasText: APPROVED_TITLE })
    .first();
  await expect(item, "D4 Dropdown 应显示「授权已批准」").toBeVisible({
    timeout: 15_000,
  });
  await expect(
    item.getByTestId("notification-item-title"),
    "通知标题逐字",
  ).toContainText(APPROVED_TITLE);
  await expect(
    item.getByTestId("notification-item-subject"),
    "通知主体应含员工标识",
  ).toContainText(p.employeeId);
  await expect(
    item.getByTestId("notification-mark-read"),
    "通知项应有「标记已读」按钮",
  ).toBeVisible({ timeout: 10_000 });
  ev.pageTexts.bellDropdown = (await dropdown.innerText()).slice(0, 1600);
  // antd Dropdown 有入场动画：等动画结束再截图，否则面板可能在透明帧里拍不到。
  await page.waitForTimeout(700);
  await shot(page, ev, "3-bell-unread-open", false);
  log(ev, "D4a done: 铃铛 unread=1，Dropdown 显示「授权已批准」");

  // ── UI-MARK-READ-BEGIN（反假绿变异锚点见 anti-false-green.mjs）──────────────
  await markReadViaUi(page, p, ev);
  // ── UI-MARK-READ-END ──

  await expect(badge, "反假绿锚点：铃铛计数应归零").toBeHidden({
    timeout: 15_000,
  });
  ev.unreadAfterMarkRead = await unreadCount(request, p.userToken);
  expect(ev.unreadAfterMarkRead, "反假绿锚点：标记已读后未读数应为 0").toBe(0);
  const readRows = await pollUntil(
    () => dbNotifications(p.userId),
    (rows) => rows.length === 1 && rows[0].readAt !== null,
  );
  expect(
    readRows[0]?.readAt,
    "反假绿锚点：真 PG read_at 应被写入",
  ).toBeTruthy();
  ev.pageTexts.afterMarkRead = (await page.locator("body").innerText()).slice(
    0,
    1200,
  );

  // 刷新后仍归零：仅本地隐藏不调 API 的变异会在此处转红。
  await page.reload();
  await page.getByTestId("notify-bell").waitFor({ timeout: 20_000 });
  await expect(
    page.getByTestId("notification-unread-badge"),
    "反假绿锚点：刷新后铃铛不应显示未读",
  ).toBeHidden({ timeout: 15_000 });
  ev.unreadAfterReload = await unreadCount(request, p.userToken);
  expect(ev.unreadAfterReload, "反假绿锚点：刷新后未读数应为 0").toBe(0);
  const reloadRows = await dbNotifications(p.userId);
  expect(reloadRows.length, "刷新后仍只有 1 条通知").toBe(1);
  expect(reloadRows[0].readAt, "刷新后 read_at 仍非 NULL").toBeTruthy();
  ev.dbAssertions.afterMarkRead = { rows: reloadRows };
  log(ev, "D4b done: 单条已读后计数 0，刷新后仍 0，真 PG read_at 已写入");

  // ── 证据收尾 ─────────────────────────────────────────────────────────────
  ev.gaps.push(
    "本旅程未启动执行器/LLM：只证明业务用户真 UI 申请、ADMIN 真 UI 批准、批准后 " +
      "user_notification 落库、A 顶栏铃铛 unread=1 → Dropdown 「授权已批准」 → " +
      "单条已读后计数 0 且刷新后仍 0；不证明批准后的真实 LLM 会话（契约 §5 非目标）。" +
      "能力/员工/版本为真 API 前置创建，业务用户 A 与临时 ADMIN 为库外 bcrypt 一次性账号；" +
      "批准/拒绝的拒绝路径由 A/C 切片覆盖，本切片截图 ≤3/视口（合计 ≤6）。",
  );
  ev.pageErrors = [...pageErrors, ...adminPageErrors].map((e) => String(e));
  expect(ev.pageErrors, ev.pageErrors.join("\n")).toEqual([]);
  expect(
    ev.screenshots.length,
    "每视口截图 ≤3（双视口合计 ≤6）",
  ).toBeLessThanOrEqual(3);
  ev.finishedAt = new Date().toISOString();
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(
    join(SHOT_DIR, `evidence-${slug(testInfo.project.name)}.json`),
    JSON.stringify(ev, null, 2),
  );
});
