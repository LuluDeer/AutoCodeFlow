/**
 * 团队记忆升格 v1 · 真栈浏览器 L4 旅程（R355 切片 D）。
 * Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis；不启动 LLM/执行器。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium。手工执行：
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *   cd apps/admin-api && npm run build          # dist 需含升格申请/审批/团队读面
 *   cd apps/admin-api && npm run migration:run  # 迁移 225 memory_promotion_request
 *   export ACF_ADMIN_USERNAME='acf-mempromo-admin-...'
 *   export ACF_ADMIN_PASSWORD='<一次性临时 ADMIN 口令>'
 *   node artifacts/verification/memory-promotion-v1/browser/temp-admin.mjs create
 *   cd apps/admin-web && npx playwright test \
 *     -c scripts/playwright.memory-promotion.config.ts
 *   node artifacts/verification/memory-promotion-v1/browser/temp-admin.mjs delete
 *
 * ## 旅程（契约 docs/plan/team-memory-promotion-v1.md §2.4）
 *   D1 真 API 前置：能力 → 员工 → 草稿版本 → 发布 → A/B 各一条 active grant、
 *      C 无 grant；A 的 private memory 用真 API seed（契约允许 API seed）；
 *      API + 真 PG 回读（employee/version/users/grants/memory 基线 0、迁移 225）。
 *   D2 用户 A 真 UI 登录 → /workbench「我的员工」→ 选中员工 → 打开记忆抽屉：
 *      私人 tab 看到 seed 内容 →「申请升格」→ 填理由 → 确认 ⇒ toast
 *      「已提交升格申请，等待管理员审批」；真 DB request pending；截图。
 *   D3 ADMIN 真 UI 登录 → /employees/:id「记忆升格」面板看到 pending 行
 *      （申请人/记忆预览/理由/时间/状态）→「批准」→ 确认框填 note → 确认
 *      ⇒ toast「已批准，团队记忆已生成」、面板状态刷新为已批准；截图。
 *      真 DB：request approved + 团队 memory 行（scope=team/owner NULL/
 *      team_id/promoted_from）；真审计 promote 1 行。
 *   D4 用户 A 刷新工作台 → 打开抽屉 →「团队记忆」tab 看到已批准内容（截图）；
 *      私人 tab 仍能看到自己的 private 行；B（有 grant）真 UI 团队 tab 可见且
 *      私人 tab 为空；C（无 grant）API 403 EMPLOYEE_GRANT_MISSING。
 *   双视口 desktop/narrow 各跑一遍；每视口截图 ≤3（合计 ≤6）+ evidence JSON。
 *
 * ## 反假绿（契约 §4）
 *   把 D3 的「面板内批准」临时改成 API 直提交（见 `UI-APPROVE-D3` 标记块），
 *   「面板状态应刷新为已批准（反假绿锚点）/批准成功 toast（反假绿锚点）」断言
 *   必须转红；`cp` 逐字还原、sha256 一致后复跑双视口必须全绿。产物见
 *   browser/anti-false-green.json。
 *
 * ## 边界
 *   不启动执行器/LLM：本旅程只证明 A 从真 UI 提交升格申请、ADMIN 从真 UI 批准、
 *   真 PG 生成团队记忆且 A/B 可见、C 无 grant 被拒；不证明团队记忆注入 Agent
 *   上下文（契约 §5 非目标 3）。员工/用户/版本为真 API 前置创建（账号导入不在
 *   本程）；A/B 登录、工作台选员工、记忆抽屉、申请/批准、团队 tab 均走真 UI。
 */
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect, test, type Page, type Locator, type APIRequestContext,
} from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3122';
const WEB_BASE = process.env.ACF_WEB_BASE ?? 'http://127.0.0.1:5189';
// 本机 dev 库 admin 口令与 .env 历史不一致：口令由进程 env 注入，临时 ADMIN 由
// run 脚本（browser/temp-admin.mjs）在库外一次性创建/删除，不写进仓库。
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD
  ?? process.env.E2E_INITIAL_ADMIN_PASSWORD
  ?? 'admin123';
// D1 业务用户口令：创建时写入，A/B 登录同一口令。
const USER_PASS = process.env.ACF_MEMPROMO_USER_PASSWORD ?? 'MemPromo2@123456';
const PROMOTE_REASON = 'R355 真栈验收：客户续约偏好应沉淀为团队事实（browser L4）';
const APPROVE_NOTE = 'R355 真栈验收：批准升格';

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(E2E_DIR, '..', '..', '..');
const API_DIR = join(REPO_ROOT, 'apps', 'admin-api');
const SHOT_DIR = join(
  REPO_ROOT, 'artifacts', 'verification', 'memory-promotion-v1', 'browser',
);
const RUN_TAG = process.env.ACF_MEMPROMO_RUN_TAG ??
  `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const DEFAULT_PROJECT_ID = '00000000-0000-0000-0000-000000000001';

// ── 真 UI 文案（workbench.zh.ts / employeeDetail.zh.ts）─────────────────────────
const TAB_PRIVATE = '私人记忆';
const TAB_TEAM = '团队记忆';
const EMPTY_PRIVATE = '还没有记忆';
const ONLY_MINE_TEXT = '只有你能看见这些记忆';
const PROMOTE_TOAST = '已提交升格申请，等待管理员审批';
const PROMOTE_DIALOG_TITLE = '申请升格为团队记忆';
const STATUS_PENDING = '待审批';
const STATUS_APPROVED = '已批准';
const APPROVE_TOAST = '已批准，团队记忆已生成';
const SENSITIVITY_INTERNAL = '内部';

/** D2 seed 内容：中文 + 特殊字符（引号 / 尖括号 / & / % / 反斜杠 / 下划线）。 */
const MEMORY_CONTENT =
  'R355 升格验收｜客户「远舟」续约偏好：深色主题 & <加急>，折扣 100% 不变；路径 C:\\temp\\_x';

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
}
interface DbMemoryRow {
  id: string;
  employeeId: string;
  ownerUserId: number | null;
  scope: string;
  teamId: string | null;
  content: string;
  sensitivity: string;
  promotedFrom: string | null;
  createdAt: Date | string;
}
interface DbPromotionRow {
  id: string;
  memoryId: string;
  employeeId: string;
  requesterUserId: number;
  teamId: string;
  status: string;
  reason: string | null;
  decisionNote: string | null;
  decidedAt: Date | string | null;
  decidedBy: string | null;
  promotedMemoryId: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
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
async function dbGrantRows(employeeId: string): Promise<DbGrantRow[]> {
  return dbQuery<DbGrantRow>(
    `SELECT "id", "employee_id" AS "employeeId", "user_id" AS "userId",
            "status", "granted_by" AS "grantedBy"
       FROM "employee_grant"
      WHERE "employee_id" = $1 ORDER BY "user_id" ASC, "granted_at" ASC`,
    [employeeId],
  );
}
async function dbMemoryRows(employeeId: string): Promise<DbMemoryRow[]> {
  return dbQuery<DbMemoryRow>(
    `SELECT "id", "employee_id" AS "employeeId", "owner_user_id" AS "ownerUserId",
            "scope", "team_id" AS "teamId", "content", "sensitivity",
            "promoted_from" AS "promotedFrom", "created_at" AS "createdAt"
       FROM "memory"
      WHERE "employee_id" = $1
      ORDER BY "created_at" ASC, "id" ASC`,
    [employeeId],
  );
}
async function dbPromotionRow(requestId: string): Promise<DbPromotionRow | null> {
  return (await dbQuery<DbPromotionRow>(
    `SELECT "id", "memory_id" AS "memoryId", "employee_id" AS "employeeId",
            "requester_user_id" AS "requesterUserId",
            "team_id" AS "teamId", "status", "reason",
            "decision_note" AS "decisionNote", "decided_at" AS "decidedAt",
            "decided_by" AS "decidedBy", "promoted_memory_id" AS "promotedMemoryId",
            "created_at" AS "createdAt", "updated_at" AS "updatedAt"
       FROM "memory_promotion_request" WHERE "id" = $1`,
    [requestId],
  ))[0] ?? null;
}
async function dbPromotionCount(employeeId: string): Promise<number> {
  const rows = await dbQuery<{ n: number }>(
    `SELECT count(*)::int AS "n" FROM "memory_promotion_request" WHERE "employee_id" = $1`, [employeeId],
  );
  return rows[0]?.n ?? -1;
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
async function dbMigration225(): Promise<string | null> {
  const rows = await dbQuery<{ name: string }>(
    `SELECT "name" FROM "migrations"
      WHERE "name" LIKE '%CreateMemoryPromotionRequest%' ORDER BY "id" DESC LIMIT 1`,
  );
  return rows[0]?.name ?? null;
}

// ── 证据 ────────────────────────────────────────────────────────────────────
interface TeamMemoryDto {
  id: string;
  employeeId: string;
  scope: string;
  content: string;
  sensitivity: 'public' | 'internal' | 'sensitive';
  createdAt: string;
  promotedFrom: string | null;
}
interface TeamMemoryPageDto {
  data: TeamMemoryDto[];
  total: number;
  page: number;
  pageSize: number;
}
interface PromotionDto {
  id: string;
  memoryId: string;
  employeeId: string;
  requesterUserId: number;
  teamId: string;
  status: 'pending' | 'approved' | 'rejected';
  reason: string | null;
  decisionNote: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
  promotedMemoryId: string | null;
  requesterUsername?: string | null;
  memoryContent?: string;
  memorySensitivity?: string;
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
  migration225: string | null;
  buildIdentity: { mainSha256: string; mainMtime: string } | null;
  employeeId: string;
  employeeName: string;
  versionId: string;
  capabilityKey: string;
  usernames: string[];
  userIds: number[];
  adminUsername: string;
  adminUserId: number | null;
  memoryId: string;
  requestId: string;
  promotedMemoryId: string;
  pageTexts: Record<string, string>;
  gaps: string[];
  screenshots: string[];
  pageErrors: string[];
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[memory-promotion-v1] ${msg}`);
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
  // 视口截图：modal/drawer 都是 fixed 层，fullPage 截图在长页面上会丢 fixed 覆盖层。
  await page.screenshot({ path: file });
  ev.screenshots.push(file);
}
function readBuildIdentity(): { mainSha256: string; mainMtime: string } | null {
  try {
    const main = join(API_DIR, 'dist', 'main.js');
    const buf = readFileSync(main);
    return { mainSha256: createHash('sha256').update(buf).digest('hex'), mainMtime: statSync(main).mtime.toISOString() };
  } catch {
    return null;
  }
}
function errorCodeOf(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const direct = (body as { errorCode?: string }).errorCode;
  if (direct) return direct;
  const nested = (body as { data?: { errorCode?: string } }).data;
  return nested?.errorCode;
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
async function openTeamTab(page: Page) {
  const tab = page.getByTestId('employee-memory-tab-team');
  await expect(tab, '抽屉应渲染「团队记忆」页签').toBeVisible({ timeout: 15_000 });
  await expect(tab).toContainText(TAB_TEAM);
  const ready = page.waitForResponse(
    (r) => r.url().includes('/memories/team') && r.request().method() === 'GET'
      && r.status() === 200,
    { timeout: 30_000 },
  );
  await tab.click();
  await ready.catch(() => undefined);
  await page.waitForTimeout(300);
}
async function apiTeamList(
  request: APIRequestContext, token: string, employeeId: string,
): Promise<TeamMemoryPageDto> {
  const resp = await request.get(
    `${API_BASE}/api/employees/${employeeId}/memories/team?page=1&pageSize=20`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  expect(resp.status(), `team list: ${await resp.text().catch(() => '')}`).toBe(200);
  return unwrap<TeamMemoryPageDto>(resp);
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
  const panel = page.getByTestId('employee-memory-promotions');
  await expect(panel, '员工详情应渲染「记忆升格」面板').toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(300);
}
/** D3 正常路径：面板 pending 行 →「批准」→ 确认（反假绿时被整体替换）。 */
async function approveViaUi(
  page: Page, p: Provisioned, ev: Evidence,
): Promise<{ requestId: string; status: 'approved'; promotedMemoryId: string }> {
  const row = promotionRow(page, p.usernames[0]);
  await expect(row, 'ADMIN 面板应出现 A 的 pending 升格行').toBeVisible({ timeout: 20_000 });
  await expect(row.getByTestId('employee-memory-promotion-requester'))
    .toContainText(p.usernames[0]);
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
/** 反假绿变异锚点：正常路径绝不调用这个函数。 */
export async function apiApproveDirect(
  request: APIRequestContext,
  p: Provisioned,
  ev: Evidence,
): Promise<{ requestId: string; status: 'approved'; promotedMemoryId: string }> {
  const resp = await request.post(
    `${API_BASE}/api/employees/${p.employeeId}/memory-promotions/${p.requestId}/approve`,
    {
      headers: { Authorization: `Bearer ${p.adminToken}` },
      data: { decisionNote: 'R355 anti-false-green mutant' },
    },
  );
  expect([200, 201], `mutant approve: ${await resp.text().catch(() => '')}`)
    .toContain(resp.status());
  log(ev, 'ANTI-FALSE-GREEN MUTANT: D3 直提交 API，绕过面板「批准」与列表刷新');
  return unwrap<{ requestId: string; status: 'approved'; promotedMemoryId: string }>(resp);
}

interface Provisioned {
  employeeId: string;
  employeeName: string;
  versionId: string;
  capabilityKey: string;
  usernames: string[];
  userIds: number[];
  adminToken: string;
  aToken: string;
  bToken: string;
  cToken: string;
  memoryId: string;
  requestId: string;
}

/** D1：真 API 前置（能力 → 员工 → 草稿版本 → 发布 → A/B grant + C 无 grant）。 */
async function provisionAsAdmin(
  request: APIRequestContext, ev: Evidence, suffix: string,
): Promise<Provisioned> {
  const admin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
  const hdr = { Authorization: `Bearer ${admin.accessToken}` };
  const label = slug(ev.project);
  const prefix = `mempromo-${label}-${suffix}`;
  const employeeName = `${prefix}-emp`;
  const usernames = [`${prefix}-ua`, `${prefix}-ub`, `${prefix}-uc`];
  const capabilityKey = `mempromo.${label}.${suffix}`;

  // 1) 能力：发布版本的能力集非空且 key 真实存在。
  const capResp = await request.post(`${API_BASE}/api/capabilities`, {
    headers: hdr,
    data: {
      key: capabilityKey,
      kind: 'skill',
      label: '团队记忆升格验收只读能力',
      visibility: 'global',
      manifest: { name: capabilityKey, description: 'R355 真栈验收能力' },
    },
  });
  expect(capResp.status(), `create capability: ${await capResp.text().catch(() => '')}`)
    .toBe(201);

  // 2) 员工。
  const empResp = await request.post(`${API_BASE}/api/employees`, {
    headers: hdr,
    data: { name: employeeName, title: '团队记忆升格验收工位' },
  });
  expect(empResp.status(), `create employee: ${await empResp.text().catch(() => '')}`).toBe(201);
  const employee = await unwrap<{ id: string }>(empResp);
  log(ev, `employee ready: ${employee.id} (${employeeName})`);

  // 3) 草稿版本 + 发布（工作台员工列表要求员工 published 且 currentVersion published）。
  const draftResp = await request.post(`${API_BASE}/api/employees/${employee.id}/versions`, {
    headers: hdr,
    data: {
      personaPrompt: '[r355] 你是团队记忆升格验收员工，只做只读能力演示。',
      capabilitySet: [capabilityKey],
      changelog: 'R355 团队记忆升格真栈验收初版',
    },
  });
  expect(draftResp.status(), `create draft: ${await draftResp.text().catch(() => '')}`).toBe(201);
  const draft = await unwrap<{ id: string }>(draftResp);
  const pubResp = await request.post(
    `${API_BASE}/api/employees/${employee.id}/versions/${draft.id}/publish`,
    { headers: hdr, data: { changelog: 'R355 团队记忆升格真栈验收发布' } },
  );
  expect(pubResp.status(), `publish: ${await pubResp.text().catch(() => '')}`).toBe(201);
  const published = await unwrap<{ id: string; status: string }>(pubResp);
  expect(published.status).toBe('published');
  log(ev, `version published: ${published.id}`);

  // 4) 三个业务用户：A/B 各有 active grant，C 无 grant。
  const userIds: number[] = [];
  for (const username of usernames) {
    const r = await request.post(`${API_BASE}/api/users`, {
      headers: hdr,
      data: {
        username,
        email: `${username}@autoflow.local`,
        password: USER_PASS,
        role: 'user',
      },
    });
    expect(r.status(), `create user ${username}: ${await r.text().catch(() => '')}`).toBe(201);
    const user = await unwrap<{ id: number }>(r);
    userIds.push(user.id);
    log(ev, `user ready: ${username} (id=${user.id})`);
  }

  // 5) A/B 各一条 active grant（同员工；capabilitySubset 空 = 不额外收窄）。
  for (const userId of [userIds[0], userIds[1]]) {
    const r = await request.post(`${API_BASE}/api/employees/${employee.id}/grants`, {
      headers: hdr,
      data: { principalKind: 'user', userId, capabilitySubset: [] },
    });
    expect(r.status(), `create grant user=${userId}: ${await r.text().catch(() => '')}`).toBe(201);
    const grant = await unwrap<{ id: string; status: string }>(r);
    expect(grant.status).toBe('active');
  }
  log(ev, 'grants ready: A/B active, C none');

  // 6) A 的 private memory 用真 API seed（契约 §2.4 允许 API seed）。
  const aLogin = await apiLogin(request, usernames[0], USER_PASS);
  const bLogin = await apiLogin(request, usernames[1], USER_PASS);
  const cLogin = await apiLogin(request, usernames[2], USER_PASS);
  const memResp = await request.post(`${API_BASE}/api/employees/${employee.id}/memories`, {
    headers: { Authorization: `Bearer ${aLogin.accessToken}` },
    data: { content: MEMORY_CONTENT, sensitivity: 'internal' },
  });
  expect(memResp.status(), `seed memory: ${await memResp.text().catch(() => '')}`).toBe(201);
  const memory = await unwrap<{ id: string }>(memResp);
  log(ev, `private memory seeded: ${memory.id}`);

  return {
    employeeId: employee.id,
    employeeName,
    versionId: published.id,
    capabilityKey,
    usernames,
    userIds,
    adminToken: admin.accessToken,
    aToken: aLogin.accessToken,
    bToken: bLogin.accessToken,
    cToken: cLogin.accessToken,
    memoryId: memory.id,
    requestId: '',
  };
}

test('团队记忆升格 v1 真栈 L4：A UI 申请 → ADMIN UI 批准 → A/B 团队 tab 可见', async (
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
    migration225: null,
    buildIdentity: readBuildIdentity(),
    employeeId: '',
    employeeName: '',
    versionId: '',
    capabilityKey: '',
    usernames: [],
    userIds: [],
    adminUsername: ADMIN_USER,
    adminUserId: null,
    memoryId: '',
    requestId: '',
    promotedMemoryId: '',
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
  ev.usernames = p.usernames;
  ev.userIds = p.userIds;
  ev.memoryId = p.memoryId;

  const migration225 = await dbMigration225();
  expect(migration225, '真 PG 应已应用迁移 225 CreateMemoryPromotionRequest').toBeTruthy();
  ev.migration225 = migration225;

  const employeeDb = await dbEmployee(p.employeeId);
  const versionDb = await dbVersion(p.versionId);
  expect(employeeDb?.status, '真 PG 员工应为 published').toBe('published');
  expect(employeeDb?.currentVersionId, '真 PG 员工 currentVersion 应为发布版本')
    .toBe(p.versionId);
  expect(versionDb?.status, '真 PG 当前版本应为 published').toBe('published');
  expect(versionDb?.capabilitySet, '版本能力集含验收能力').toContain(p.capabilityKey);
  const userDbs = await Promise.all(p.userIds.map((id) => dbUser(id)));
  expect(userDbs.map((u) => u?.username).sort(), '真 PG 应有 3 个业务用户')
    .toEqual([...p.usernames].sort());
  expect(userDbs.every((u) => u?.role === 'user' && u?.isActive), '业务用户均 active')
    .toBe(true);
  const adminDb = await dbUserByUsername(ADMIN_USER);
  expect(adminDb?.role, '临时 ADMIN 角色 admin').toBe('admin');
  expect(adminDb?.isActive, '临时 ADMIN active').toBe(true);
  ev.adminUserId = adminDb?.id ?? null;
  const grants = await dbGrantRows(p.employeeId);
  expect(grants.map((g) => Number(g.userId)).sort(), '真 PG 应只有 A/B 两条授权')
    .toEqual([p.userIds[0], p.userIds[1]].sort());
  expect(grants.every((g) => g.status === 'active'), 'D1 授权均 active').toBe(true);
  const memoryBaseline = await dbMemoryRows(p.employeeId);
  expect(memoryBaseline.length, 'D1 起点记忆基线应为 1 行（A 的 private seed）').toBe(1);
  expect(memoryBaseline[0].scope, 'D1 seed 行 scope=private').toBe('private');
  expect(Number(memoryBaseline[0].ownerUserId), 'D1 seed 行 owner=A').toBe(p.userIds[0]);
  expect(memoryBaseline[0].content, 'D1 seed 内容逐字一致').toBe(MEMORY_CONTENT);
  expect(await dbPromotionCount(p.employeeId), 'D1 起点升格申请基线应为 0').toBe(0);

  const teamBeforeA = await apiTeamList(request, p.aToken, p.employeeId);
  expect(teamBeforeA.total, 'D1 批准前 A 团队读面 total=0').toBe(0);
  const teamBeforeB = await apiTeamList(request, p.bToken, p.employeeId);
  expect(teamBeforeB.total, 'D1 批准前 B 团队读面 total=0').toBe(0);
  const teamBeforeC = await request.get(
    `${API_BASE}/api/employees/${p.employeeId}/memories/team?page=1&pageSize=20`,
    { headers: { Authorization: `Bearer ${p.cToken}` } },
  );
  const teamBeforeCBody = await teamBeforeC.json().catch(() => ({}));
  expect(teamBeforeC.status(), 'D1 C 无 grant 读团队记忆应 403').toBe(403);
  expect(errorCodeOf(teamBeforeCBody), 'D1 C 错误码 EMPLOYEE_GRANT_MISSING')
    .toBe('EMPLOYEE_GRANT_MISSING');

  ev.dbAssertions.afterProvision = {
    employee: employeeDb,
    version: versionDb,
    users: userDbs,
    admin: adminDb,
    grants,
    memories: memoryBaseline,
  };
  ev.apiAssertions.provision = {
    employeeId: p.employeeId,
    employeeName: p.employeeName,
    versionId: p.versionId,
    capabilityKey: p.capabilityKey,
    usernames: p.usernames,
    userIds: p.userIds,
    memoryId: p.memoryId,
    teamBefore: { a: teamBeforeA.total, b: teamBeforeB.total, c: teamBeforeC.status() },
  };
  log(ev, `D1 ready: employee=${p.employeeId}, users=${p.userIds.join(',')}, `
    + `migration225=${migration225}`);

  // ── D2 A 真 UI：登录 → 工作台 → 私人 tab 看到 seed → 申请升格 ───────────────
  await browserLogin(page, p.usernames[0], USER_PASS);
  await page.goto('/workbench');
  await openWorkbenchRailIfNeeded(page);
  await selectEmployee(page, p.employeeName);
  await openMemoryDrawer(page);

  const privateTab = page.getByTestId('employee-memory-tab-private');
  await expect(privateTab, '抽屉应有「私人记忆」页签').toBeVisible({ timeout: 15_000 });
  await expect(privateTab).toContainText(TAB_PRIVATE);
  const privateItem = page.getByTestId('employee-memory-item').first();
  await expect(privateItem, 'A 私人 tab 应看到 seed 记忆').toBeVisible({ timeout: 15_000 });
  await expect(privateItem).toContainText(MEMORY_CONTENT.slice(0, 20));

  const promoteBtn = page.getByTestId('employee-memory-promote');
  await expect(promoteBtn, 'internal 记忆行应有「申请升格」入口').toBeVisible({ timeout: 10_000 });
  await promoteBtn.click();
  const promoteDialog = page.getByTestId('employee-memory-promote-dialog');
  await expect(promoteDialog, '申请升格弹窗应打开').toBeVisible({ timeout: 15_000 });
  await expect(
    page.locator('.ant-modal:visible .ant-modal-title').filter({ hasText: PROMOTE_DIALOG_TITLE }).first(),
    '申请升格弹窗标题应正确',
  ).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('employee-memory-promote-reason').fill(PROMOTE_REASON);
  // 等 antd Modal 的淡入/位移动画结束，截图要拍到带理由的确认框。
  await page.waitForTimeout(500);
  await shot(page, ev, '1-user-promote-reason');
  const postPromote = page.waitForResponse(
    (r) => r.url().includes(`/api/employees/${p.employeeId}/memories/${p.memoryId}/promote`)
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await page.getByTestId('employee-memory-promote-confirm').click();
  const respPromote = await postPromote;
  expect([200, 201], `UI 提交升格申请应成功：${await respPromote.text().catch(() => '')}`)
    .toContain(respPromote.status());
  const promotion = await unwrap<PromotionDto>(respPromote);
  expect(promotion.status, '申请响应 status=pending').toBe('pending');
  expect(promotion.id, '申请响应应带 request id').toBeTruthy();
  const posted = JSON.parse(respPromote.request().postData() ?? '{}') as { reason?: string };
  expect(posted.reason, 'POST 载荷 reason 必须等于 UI 输入').toBe(PROMOTE_REASON);
  expect(posted).not.toHaveProperty('employeeId');
  p.requestId = promotion.id;
  ev.requestId = promotion.id;
  ev.apiAssertions.promote = {
    status: respPromote.status(),
    request: posted,
    response: promotion,
  };

  const promoteToast = page.locator('.ant-message-notice')
    .filter({ hasText: PROMOTE_TOAST }).first();
  await expect(promoteToast, '申请成功 toast 应出现').toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('employee-memory-promote-dialog'), '提交成功后弹窗应关闭')
    .toBeHidden({ timeout: 15_000 });

  const pendingDb = await dbPromotionRow(ev.requestId);
  expect(pendingDb?.status, 'D2 真 DB 申请应为 pending').toBe('pending');
  expect(pendingDb?.memoryId, 'D2 真 DB memory_id 指向 seed 行').toBe(p.memoryId);
  expect(pendingDb?.employeeId, 'D2 真 DB employee_id').toBe(p.employeeId);
  expect(pendingDb?.requesterUserId, 'D2 真 DB requester 应为 A').toBe(p.userIds[0]);
  expect(pendingDb?.teamId, 'D2 真 DB team_id 应为默认项目').toBe(DEFAULT_PROJECT_ID);
  expect(pendingDb?.reason, 'D2 真 DB reason 逐字一致').toBe(PROMOTE_REASON);
  expect(pendingDb?.decidedAt, 'pending 不应有 decidedAt').toBeNull();
  expect(pendingDb?.decidedBy, 'pending 不应有 decidedBy').toBeNull();
  expect(pendingDb?.promotedMemoryId, 'pending 不应有 promotedMemoryId').toBeNull();
  const requestAudits = await dbAuditRows('employee.memory.promote_request', p.employeeId);
  expect(requestAudits.length, 'D2 真审计 promote_request 应 1 行').toBe(1);
  const requestDetail = requestAudits[0].detail ?? {};
  expect(requestDetail.memoryId, 'promote_request 审计 detail.memoryId').toBe(p.memoryId);
  expect(requestDetail.employeeId, 'promote_request 审计 detail.employeeId').toBe(p.employeeId);
  expect(requestDetail.requesterUserId, 'promote_request 审计 detail.requesterUserId')
    .toBe(p.userIds[0]);
  expect(requestDetail.teamId, 'promote_request 审计 detail.teamId').toBe(DEFAULT_PROJECT_ID);
  expect(requestDetail.reason, 'promote_request 审计 detail.reason').toBe(PROMOTE_REASON);
  expect(JSON.stringify(requestDetail), 'promote_request 审计 detail 不得含正文')
    .not.toContain('远舟');
  ev.dbAssertions.afterPromote = { request: pendingDb, audits: requestAudits };
  ev.pageTexts.afterPromote = (await page.getByTestId('employee-memory-drawer').innerText())
    .slice(0, 1200);
  log(ev, `D2 done: request=${ev.requestId} pending, DB/audit ok`);

  // ── D3 ADMIN 真 UI：员工详情「记忆升格」面板 → 批准 ─────────────────────────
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
    const row = promotionRow(adminPage, p.usernames[0]);
    await expect(row, 'ADMIN 面板应出现 A 的 pending 行').toBeVisible({ timeout: 20_000 });
    await expect(row.getByTestId('employee-memory-promotion-preview'))
      .toContainText(MEMORY_CONTENT.slice(0, 20));
    await expect(row.getByTestId('employee-memory-promotion-reason'))
      .toContainText(PROMOTE_REASON);
    await expect(row.getByTestId('employee-memory-promotion-status'))
      .toContainText(STATUS_PENDING);
    await row.scrollIntoViewIfNeeded();
    await adminPage.waitForTimeout(300);
    ev.pageTexts.adminPending = (await panel.innerText()).slice(0, 1600);
    await shot(adminPage, ev, '2-admin-pending');
    log(ev, 'D3a done: ADMIN 面板 pending 行 A/预览/理由/时间/状态可见');

    // ── UI-APPROVE-D3-BEGIN ──
    const approval = await approveViaUi(adminPage, p, ev);
    // ── UI-APPROVE-D3-END ──
    expect(approval.status, '批准响应 approved').toBe('approved');
    expect(approval.promotedMemoryId, '批准响应 promotedMemoryId 非空').toBeTruthy();
    ev.promotedMemoryId = approval.promotedMemoryId;

    // 反假绿核心断言：只有面板内批准成功才会刷新行状态；toast 作为同批锚点。
    await expect(row.getByTestId('employee-memory-promotion-status'),
      '面板状态应刷新为「已批准」（反假绿锚点）').toContainText(STATUS_APPROVED, {
      timeout: 20_000,
    });
    await expect(adminPage.locator('.ant-message-notice').filter({ hasText: APPROVE_TOAST }).first(),
      '批准成功 toast 应出现（反假绿锚点）').toBeVisible({ timeout: 15_000 });
    await expect(row.getByTestId('employee-memory-promotion-approve'),
      '已批准行不应再有「批准」按钮').toHaveCount(0);

    const approvedDb = await dbPromotionRow(ev.requestId);
    expect(approvedDb?.status, 'D3 真 DB 申请应为 approved').toBe('approved');
    expect(approvedDb?.decidedBy, 'D3 decidedBy 应为临时 ADMIN').toBe(ADMIN_USER);
    expect(approvedDb?.decisionNote, 'D3 decisionNote 逐字一致').toBe(APPROVE_NOTE);
    expect(approvedDb?.promotedMemoryId, 'D3 申请 promotedMemoryId 与响应一致')
      .toBe(approval.promotedMemoryId);
    const memoryRows = await dbMemoryRows(p.employeeId);
    expect(memoryRows.length, 'D3 真 DB 应有 2 行记忆（private + team）').toBe(2);
    const sourceRow = memoryRows.find((r) => r.id === p.memoryId);
    expect(sourceRow?.scope, 'D3 源记忆仍为 private').toBe('private');
    const teamRow = memoryRows.find((r) => r.id === approval.promotedMemoryId);
    expect(teamRow, 'D3 真 DB 应存在团队记忆行').toBeTruthy();
    expect(teamRow?.scope, 'D3 团队行 scope=team').toBe('team');
    expect(teamRow?.ownerUserId, 'D3 团队行 owner 必须 NULL').toBeNull();
    expect(teamRow?.teamId, 'D3 团队行 team_id 应为默认项目').toBe(DEFAULT_PROJECT_ID);
    expect(teamRow?.content, 'D3 团队行内容逐字一致').toBe(MEMORY_CONTENT);
    expect(teamRow?.sensitivity, 'D3 团队行敏感级 internal').toBe('internal');
    expect(teamRow?.promotedFrom, 'D3 团队行 promoted_from 指向源记忆').toBe(p.memoryId);
    const approveAudits = await dbAuditRows('employee.memory.promote', p.employeeId);
    expect(approveAudits.length, 'D3 真审计 promote 应 1 行').toBe(1);
    const approveDetail = approveAudits[0].detail ?? {};
    expect(approveDetail.memoryId, 'promote 审计 detail.memoryId').toBe(p.memoryId);
    expect(approveDetail.promotedMemoryId, 'promote 审计 detail.promotedMemoryId')
      .toBe(approval.promotedMemoryId);
    expect(approveDetail.employeeId, 'promote 审计 detail.employeeId').toBe(p.employeeId);
    expect(approveDetail.teamId, 'promote 审计 detail.teamId').toBe(DEFAULT_PROJECT_ID);
    expect(approveDetail.note, 'promote 审计 detail.note').toBe(APPROVE_NOTE);
    expect(JSON.stringify(approveDetail), 'promote 审计 detail 不得含正文').not.toContain('远舟');
    ev.dbAssertions.afterApprove = {
      request: approvedDb,
      memories: memoryRows,
      audits: approveAudits,
    };
    log(ev, `D3 done: approved, promotedMemory=${approval.promotedMemoryId}, audit=1`);

    // ── D4 A 刷新 → 团队 tab 可见 + B 可见 + C 403 ────────────────────────────
    await page.reload();
    await openWorkbenchRailIfNeeded(page);
    await selectEmployee(page, p.employeeName);
    await openMemoryDrawer(page);
    await openTeamTab(page);
    const teamItem = page.getByTestId('employee-memory-team-item').first();
    await expect(teamItem, 'A 团队 tab 应显示已批准内容（反假绿锚点）')
      .toBeVisible({ timeout: 20_000 });
    await expect(teamItem).toContainText(MEMORY_CONTENT.slice(0, 20));
    await expect(teamItem, '团队行应显示敏感级').toContainText(SENSITIVITY_INTERNAL);
    await expect(page.getByTestId('employee-memory-team-total'), 'A 团队记忆 total=1')
      .toContainText('共 1 条');
    ev.pageTexts.teamVisible = (await page.getByTestId('employee-memory-drawer').innerText())
      .slice(0, 1600);
    await shot(page, ev, '3-team-visible');

    // 私人 tab 仍能看到自己的 private 行（升格不删除源记忆）。
    await page.getByTestId('employee-memory-tab-private').click();
    await expect(page.getByTestId('employee-memory-item').first(), 'A 私人 tab 仍可见源记忆')
      .toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('employee-memory-item').first())
      .toContainText(MEMORY_CONTENT.slice(0, 20));

    const teamA = await apiTeamList(request, p.aToken, p.employeeId);
    expect(teamA.total, 'D4 A API 团队读面 total=1').toBe(1);
    expect(teamA.data[0]?.id, 'D4 A API 团队行 id').toBe(approval.promotedMemoryId);
    expect(teamA.data[0]?.content, 'D4 A API 团队行内容逐字一致').toBe(MEMORY_CONTENT);
    expect(teamA.data[0]?.scope, 'D4 A API 团队行 scope=team').toBe('team');
    expect(teamA.data[0]?.promotedFrom, 'D4 A API promotedFrom').toBe(p.memoryId);
    const teamB = await apiTeamList(request, p.bToken, p.employeeId);
    expect(teamB.total, 'D4 B（有 grant）API 团队读面 total=1').toBe(1);
    expect(teamB.data[0]?.id, 'D4 B 与 A 看到同一团队记忆').toBe(approval.promotedMemoryId);
    ev.apiAssertions.teamReads = {
      a: { total: teamA.total, rows: teamA.data },
      b: { total: teamB.total, rows: teamB.data },
    };

    // B 真 UI：私人 tab 无 A 的记忆，团队 tab 可见同一条内容。
    const contextB = await browser.newContext({
      baseURL: WEB_BASE,
      viewport: page.viewportSize() ?? undefined,
    });
    const pageB = await contextB.newPage();
    const pageBErrors: Error[] = [];
    pageB.on('pageerror', (e) => pageBErrors.push(e));
    try {
      await pageB.addInitScript(() => {
        localStorage.setItem('autoflow-lang', 'zh');
      });
      await browserLogin(pageB, p.usernames[1], USER_PASS);
      await pageB.goto('/workbench');
      await openWorkbenchRailIfNeeded(pageB);
      await selectEmployee(pageB, p.employeeName);
      await openMemoryDrawer(pageB);
      const emptyB = pageB.getByTestId('employee-memory-empty');
      await expect(emptyB, 'B 私人 tab 不应看到 A 的私人记忆').toBeVisible({ timeout: 15_000 });
      await expect(emptyB).toContainText(EMPTY_PRIVATE);
      await expect(emptyB).toContainText(ONLY_MINE_TEXT);
      await openTeamTab(pageB);
      const teamItemB = pageB.getByTestId('employee-memory-team-item').first();
      await expect(teamItemB, 'B 团队 tab 应看到已批准的团队记忆').toBeVisible({
        timeout: 20_000,
      });
      await expect(teamItemB).toContainText(MEMORY_CONTENT.slice(0, 20));
      await expect(pageB.getByTestId('employee-memory-team-total')).toContainText('共 1 条');
      ev.pageTexts.teamVisibleB = (await pageB.getByTestId('employee-memory-drawer').innerText())
        .slice(0, 1200);
      ev.pageErrors.push(...pageBErrors.map((e) => String(e)));
    } finally {
      await contextB.close().catch(() => undefined);
    }

    // C 真 API：无 grant，团队读面必须 403 且无数据泄露。
    const teamC = await request.get(
      `${API_BASE}/api/employees/${p.employeeId}/memories/team?page=1&pageSize=20`,
      { headers: { Authorization: `Bearer ${p.cToken}` } },
    );
    const teamCBody = await teamC.json().catch(() => ({}));
    expect(teamC.status(), 'D4 C 无 grant 团队读面应 403').toBe(403);
    expect(errorCodeOf(teamCBody), 'D4 C 错误码 EMPLOYEE_GRANT_MISSING')
      .toBe('EMPLOYEE_GRANT_MISSING');
    expect(JSON.stringify(teamCBody), 'D4 C 响应不得泄露团队记忆内容').not.toContain('远舟');
    ev.apiAssertions.teamReadC = { status: teamC.status(), body: teamCBody };

    const memoryRowsFinal = await dbMemoryRows(p.employeeId);
    expect(memoryRowsFinal.length, 'D4 终态真 DB 2 行（private + team）').toBe(2);
    ev.dbAssertions.finalMemories = memoryRowsFinal;
    log(ev, 'D4 done: A/B 团队 tab 可见，C 403，真 DB 2 行');
  } finally {
    await adminContext.close().catch(() => undefined);
  }

  // ── 证据收尾 ─────────────────────────────────────────────────────────────
  ev.gaps.push(
    '本旅程未启动执行器/LLM：只证明 A 从真 UI 提交升格申请、ADMIN 从真 UI 批准、'
    + '真 PG 生成团队记忆且 A/B 可见、C 无 grant 被拒；不证明团队记忆注入 Agent '
    + '上下文（契约 §5 非目标 3）。员工/用户/版本/private seed 为真 API 前置创建'
    + '（账号导入不在本程）；A/B 登录、工作台选员工、记忆抽屉、申请/批准、团队 tab '
    + '均走真 UI。C 无 grant 只做真 API 断言（无 grant 用户工作台不出现该员工）。',
  );
  ev.pageErrors = [...pageErrors, ...ev.pageErrors, ...adminPageErrors.map((e) => String(e))]
    .map((e) => String(e));
  expect(ev.pageErrors, ev.pageErrors.join('\n')).toEqual([]);
  expect(ev.screenshots.length, '每视口截图 ≤3（双视口合计 ≤6）').toBeLessThanOrEqual(3);
  ev.finishedAt = new Date().toISOString();
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(
    join(SHOT_DIR, `evidence-${slug(testInfo.project.name)}.json`),
    JSON.stringify(ev, null, 2),
  );
});
