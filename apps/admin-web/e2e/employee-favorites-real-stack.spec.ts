/**
 * 员工收藏与置顶 v1 · 真栈浏览器 L4 旅程（R353 切片 D）。
 * Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis；不启动 LLM/执行器。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium。手工执行：
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *   cd apps/admin-api && npm run build          # dist 需含 PUT/DELETE employee-desk/:id/favorite
 *   export ACF_ADMIN_USERNAME='acf-fav-admin-...'
 *   export ACF_ADMIN_PASSWORD='<一次性临时 ADMIN 口令>'
 *   node artifacts/verification/employee-favorites-v1/browser/temp-admin.mjs create
 *   cd apps/admin-web && npx playwright test -c scripts/playwright.employee-favorites.config.ts
 *   node artifacts/verification/employee-favorites-v1/browser/temp-admin.mjs delete
 *
 * ## 旅程（契约 docs/plan/employee-favorites-v1.md §2.4）
 *   E1 真 API 前置：能力 → 2 个已发布员工（A 对照 / Z 收藏目标：名称锚定初始顺序）
 *      → 业务用户 A（临时，bcrypt 由真 API 创建）→ 每人 1 条 active grant；
 *      GET desk 初始顺序 [对照, 目标]、favorite=false；真 PG 回读。
 *   E2 A 真 UI 登录 → 工作台「发现员工」→ 搜索目标员工 → 星标按钮 →
 *      星标态可见；截图 1。
 *   E3 关闭抽屉 →「我的员工」目标员工置顶且星标；刷新后仍保持（服务端持久化）；
 *      GET desk/directory favorite=true；真 PG employee_favorite 1 行；截图 2。
 *   E4 再开抽屉取消星标 → 星标态消失；关闭抽屉 →「我的员工」恢复原顺序；
 *      真 PG 0 行；截图 3。
 *   双视口 desktop/narrow 各跑一遍；每视口截图 ≤3（合计 ≤6）+ evidence JSON。
 *
 * ## 反假绿（契约 §2.4 / §4）
 *   把 E2 的目录星标动作临时替换为 `simulateLocalFavoriteWithoutApi`：只改本地 DOM
 *   星标态、不发 PUT、不落库（等价「星标按钮只改本地 state 不调 API」），
 *   「刷新后我的员工仍为星标」断言必须转红；逐字还原 + sha256 一致后双视口 2 passed。
 *   说明：写域硬约束禁止改 src/**，因此变异注入在 spec 标记块内（不改产品源码），
 *   效果仍是本地假星标 + 真刷新回退。产物见 browser/anti-false-green.json。
 *
 * ## 边界
 *   本旅程不启动执行器/LLM：只证明业务用户从真 UI 目录星标/取消星标、我的员工置顶
 *   与取消后恢复、真 PG 持久化；不证明真实 LLM 会话（契约 §5 非目标）。员工/用户/
 *   授权为真 API 前置创建；星标与我的员工读取为真 UI。
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect, test, type Page, type Locator, type APIRequestContext,
} from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3120';
// 本机 dev 库 admin 口令与 .env 历史不一致：口令由进程 env 注入，临时 ADMIN 由
// run 脚本（browser/temp-admin.mjs）在库外一次性创建/删除，不写进仓库。
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD
  ?? process.env.E2E_INITIAL_ADMIN_PASSWORD
  ?? 'admin123';
// 业务用户 A：由 spec 通过真 API 创建（真 bcrypt 落库），跑完由 cleanupFixtures 删除。
const USER_PASS = process.env.ACF_FAV_USER_PASSWORD ?? 'FavV1@123456';

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(E2E_DIR, '..', '..', '..');
const API_DIR = join(REPO_ROOT, 'apps', 'admin-api');
const SHOT_DIR = join(
  REPO_ROOT, 'artifacts', 'verification', 'employee-favorites-v1', 'browser',
);
const RUN_TAG = process.env.ACF_FAV_RUN_TAG ??
  `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

// ── 真 PG 只读断言 + 测试收尾清理（连接参数取根 .env；host 固定 127.0.0.1）────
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
interface DbUserRow { id: number; username: string; role: string; isActive: boolean }
interface DbGrantRow { id: string; employeeId: string; userId: number; status: string }
interface DbFavoriteRow { id: string; employeeId: string; userId: number; createdAt: Date | string }

async function dbEmployee(employeeId: string): Promise<DbEmployeeRow | null> {
  return (await dbQuery<DbEmployeeRow>(
    `SELECT "id", "name", "title", "status", "current_version_id" AS "currentVersionId" FROM "employee" WHERE "id" = $1`,
    [employeeId],
  ))[0] ?? null;
}
async function dbUserByUsername(username: string): Promise<DbUserRow | null> {
  return (await dbQuery<DbUserRow>(
    `SELECT "id", "username", "role", "isActive" FROM "users" WHERE "username" = $1`, [username],
  ))[0] ?? null;
}
async function dbGrantRowsFor(employeeIds: string[], userId: number): Promise<DbGrantRow[]> {
  return dbQuery<DbGrantRow>(
    `SELECT "id", "employee_id" AS "employeeId", "user_id" AS "userId", "status" FROM "employee_grant" WHERE "employee_id" = ANY($1::uuid[]) AND "user_id" = $2 ORDER BY "granted_at" ASC, "id" ASC`,
    [employeeIds, userId],
  );
}
async function dbFavoriteRows(userId: number, employeeId?: string): Promise<DbFavoriteRow[]> {
  const params: unknown[] = [userId];
  let where = `"user_id" = $1`;
  if (employeeId) {
    params.push(employeeId);
    where += ` AND "employee_id" = $2`;
  }
  return dbQuery<DbFavoriteRow>(
    `SELECT "id", "employee_id" AS "employeeId", "user_id" AS "userId", "created_at" AS "createdAt" FROM "employee_favorite" WHERE ${where} ORDER BY "created_at" ASC`,
    params,
  );
}

// ── 证据 ────────────────────────────────────────────────────────────────────
interface EmployeeFixture { id: string; name: string; title: string; versionId: string }
interface DirectoryItemDto {
  employeeId: string; name: string; title: string | null;
  grantState: 'granted' | 'pending' | 'none'; pendingRequestId: string | null;
  favorite?: boolean;
}
interface DirectoryListDto { data: DirectoryItemDto[]; total: number; page: number; pageSize: number }
interface DeskItemDto {
  employeeId: string; name: string; favorite?: boolean;
  grant: { id: string };
}
interface DeskListDto { data: DeskItemDto[]; total: number; page: number; pageSize: number }
interface FavoriteResponseDto { employeeId: string; favorite: boolean }
interface Evidence {
  startedAt: string; finishedAt?: string; project: string; runTag: string;
  level: 'L4-browser-real-stack'; steps: string[];
  apiAssertions: Record<string, unknown>; dbAssertions: Record<string, unknown>;
  employees: EmployeeFixture[]; username: string; userId: number; adminUsername: string;
  initialDeskOrder: string[]; favoritedDeskOrder: string[]; restoredDeskOrder: string[];
  screenshots: string[]; pageTexts: Record<string, string>; gaps: string[]; pageErrors: string[];
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[employee-favorites-v1] ${msg}`);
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

// ── API 读写 ────────────────────────────────────────────────────────────────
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
async function deskList(request: APIRequestContext, token: string): Promise<DeskListDto> {
  const resp = await request.get(`${API_BASE}/api/employee-desk?page=1&pageSize=100`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(resp.status(), `desk: ${await resp.text().catch(() => '')}`).toBe(200);
  return unwrap<DeskListDto>(resp);
}
async function directoryItem(
  request: APIRequestContext, token: string, employeeId: string, employeeName: string,
): Promise<DirectoryItemDto | null> {
  return (await directoryList(request, token, employeeName)).data
    .find((row) => row.employeeId === employeeId) ?? null;
}

// ── 工作台 / 发现员工抽屉 ────────────────────────────────────────────────────
async function openWorkbenchRailIfNeeded(page: Page) {
  await page.getByTestId('workbench-shell').waitFor({ timeout: 20_000 });
  const railToggle = page.getByTestId('workbench-rail-toggle');
  if (await railToggle.isVisible().catch(() => false)) {
    // 窄屏 WorkbenchShell 可能默认把 rail 抽屉打开（aria-expanded=true）；
    // 此时再点 toggle 是关闭，且搜索输入会盖住 toggle 拦截点击。
    const expanded = await railToggle.getAttribute('aria-expanded');
    if (expanded !== 'true') {
      await railToggle.click();
      await page.waitForTimeout(300);
    }
  }
}
async function openDiscoverDrawer(page: Page) {
  await openWorkbenchRailIfNeeded(page);
  const trigger = page.getByTestId('workbench-employee-discover');
  await expect(trigger, '工作台应出现「发现员工」入口').toBeVisible({ timeout: 20_000 });
  await trigger.click();
  await expect(page.getByTestId('employee-directory-drawer'), '发现员工抽屉应打开')
    .toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);
}
async function closeDiscoverDrawer(page: Page) {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('employee-directory-drawer'), '发现员工抽屉应关闭')
    .toBeHidden({ timeout: 15_000 });
  await page.waitForTimeout(400);
}
function directoryRow(page: Page, employeeName: string): Locator {
  return page.getByTestId('employee-directory-row').filter({ hasText: employeeName }).first();
}
/** 目录默认 20/页且共享 dev 库已有历史员工：反复「加载更多」直到目标行出现。 */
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
function directorySearchInput(page: Page): Locator {
  return page.getByTestId('employee-directory-search').locator('input');
}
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
async function openDirectoryTarget(page: Page, employeeName: string): Promise<Locator> {
  await openDiscoverDrawer(page);
  await searchDirectory(page, employeeName);
  const row = await ensureDirectoryRow(page, employeeName);
  await expect(row, `发现员工抽屉应包含 ${employeeName}`).toBeVisible({ timeout: 20_000 });
  return row;
}
function directoryFavoriteButton(row: Locator): Locator {
  return row.getByTestId('employee-directory-favorite');
}
function workbenchSection(page: Page): Locator {
  return page.getByTestId('workbench-employees');
}
function workbenchRow(page: Page, employeeName: string): Locator {
  // 星标按钮是行按钮的兄弟节点（避免嵌套 button），行容器是 .cxwb-employee-row。
  return workbenchSection(page).locator('.cxwb-employee-row')
    .filter({ hasText: employeeName }).first();
}
function workbenchFavoriteButton(row: Locator): Locator {
  return row.getByTestId('workbench-employee-favorite');
}
/**
 * 星标态唯一读数：优先 `data-favorite`，回退 `aria-pressed`。
 * 两者都缺时返回 null，让断言明确暴露契约缺失，而不是把「没有按钮」当 false。
 */
async function favoriteState(button: Locator): Promise<string | null> {
  if (!(await button.count())) return null;
  const dataFavorite = await button.getAttribute('data-favorite');
  if (dataFavorite !== null) return dataFavorite;
  const ariaPressed = await button.getAttribute('aria-pressed');
  if (ariaPressed !== null) return ariaPressed;
  return null;
}
async function expectFavoriteState(button: Locator, expected: boolean, message: string) {
  await expect(button, `${message}（星标按钮应存在）`).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => favoriteState(button), { message, timeout: 15_000 })
    .toBe(String(expected));
}
async function workbenchOrder(page: Page): Promise<string[]> {
  const rows = workbenchSection(page).getByTestId('workbench-rail-employee');
  await expect(rows.first(), '「我的员工」应有行').toBeVisible({ timeout: 20_000 });
  return rows.evaluateAll((els) => els.map((el) => {
    const title = el.getAttribute('title');
    if (title) return title;
    const nameNode = el.querySelector('.cxwb-employee-name');
    if (nameNode?.textContent) return nameNode.textContent.trim();
    return (el.textContent ?? '').trim().split(/\s+/)[0] ?? '';
  }));
}
async function expectWorkbenchFirst(page: Page, employeeName: string, message: string) {
  await expect.poll(async () => (await workbenchOrder(page))[0], { message, timeout: 20_000 })
    .toBe(employeeName);
}
function waitFavoriteResponse(page: Page, employeeId: string, method: 'PUT' | 'DELETE') {
  return page.waitForResponse(
    (r) => r.url().includes(`/api/employee-desk/${employeeId}/favorite`)
      && r.request().method() === method,
    { timeout: 8_000 },
  ).catch(() => null);
}

// ── 反假绿变异专用：只改本地 DOM 星标态、不发请求（正常路径绝不调用）─────────
export async function simulateLocalFavoriteWithoutApi(row: Locator): Promise<void> {
  const button = directoryFavoriteButton(row);
  await expect(button, '变异体：目录星标按钮应存在').toBeVisible({ timeout: 15_000 });
  await button.evaluate((el) => {
    el.setAttribute('data-favorite', 'true');
    el.setAttribute('aria-pressed', 'true');
    el.setAttribute('data-favorite-mutant', 'local-only');
  });
  console.log('[employee-favorites-v1] ANTI-FALSE-GREEN MUTANT: 只改本地 DOM 星标态，未发 PUT');
}

interface Provisioned {
  employees: EmployeeFixture[]; target: EmployeeFixture; control: EmployeeFixture;
  capabilityKey: string; username: string; userId: number;
  adminToken: string; adminUserId: number | null; userToken: string;
}

/** E1 前置：能力 → 2 个员工（对照/目标）→ 发布 → 业务用户 A → 每人 1 条授权。 */
async function provisionAsAdmin(request: APIRequestContext, ev: Evidence, suffix: string): Promise<Provisioned> {
  const admin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
  const hdr = { Authorization: `Bearer ${admin.accessToken}` };
  const label = slug(ev.project);
  const prefix = `fav-${label}-${suffix}`;
  const username = `${prefix}-user`;
  const capabilityKey = `fav.${label}.${suffix}`;

  const capResp = await request.post(`${API_BASE}/api/capabilities`, {
    headers: hdr,
    data: {
      key: capabilityKey, kind: 'skill', label: '员工收藏验收只读能力', visibility: 'global',
      manifest: { name: capabilityKey, description: 'R353 真栈验收能力' },
    },
  });
  expect(capResp.status(), `create capability: ${await capResp.text().catch(() => '')}`).toBe(201);
  // 尽早登记清理状态：provision 中途失败时 afterEach 也能回收已创建行。
  CLEANUP.capabilityKey = capabilityKey;

  // A- 开头的对照员工在 original desk 排序（lastActive null → name ASC）中先于 Z- 目标，
  // 收藏后 favorite DESC 必须把目标顶到第一行，取消后恢复对照第一。
  const specs = [
    { key: 'control', name: `A-对照-${prefix}`, title: '对照岗位' },
    { key: 'target', name: `Z-收藏-${prefix}`, title: '收藏目标岗位' },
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
      data: {
        personaPrompt: `[r353] ${spec.name} 只做只读能力演示。`,
        capabilitySet: [capabilityKey],
        changelog: 'R353 员工收藏真栈验收初版',
      },
    });
    expect(draftResp.status(), `create draft ${spec.name}: ${await draftResp.text().catch(() => '')}`).toBe(201);
    const draft = await unwrap<{ id: string }>(draftResp);
    const pubResp = await request.post(
      `${API_BASE}/api/employees/${employee.id}/versions/${draft.id}/publish`,
      { headers: hdr, data: { changelog: 'R353 员工收藏真栈验收发布' } },
    );
    expect(pubResp.status(), `publish ${spec.name}: ${await pubResp.text().catch(() => '')}`).toBe(201);
    const published = await unwrap<{ id: string; status: string }>(pubResp);
    expect(published.status).toBe('published');
    employees.push({ id: employee.id, name: spec.name, title: spec.title, versionId: published.id });
    CLEANUP.employeeIds.push(employee.id);
    log(ev, `employee ready: ${employee.id} (${spec.name})`);
  }

  const userResp = await request.post(`${API_BASE}/api/users`, {
    headers: hdr,
    data: {
      username, email: `${username}@autoflow.local`, password: USER_PASS, role: 'user',
    },
  });
  expect(userResp.status(), `create user ${username}: ${await userResp.text().catch(() => '')}`).toBe(201);
  const user = await unwrap<{ id: number }>(userResp);
  CLEANUP.username = username;
  log(ev, `user ready: ${username} (id=${user.id})`);

  for (const employee of employees) {
    const grantResp = await request.post(`${API_BASE}/api/employees/${employee.id}/grants`, {
      headers: hdr,
      data: { userId: user.id, capabilitySubset: [] },
    });
    expect(grantResp.status(), `create grant ${employee.name}: ${await grantResp.text().catch(() => '')}`).toBe(201);
  }

  const targetLogin = await apiLogin(request, username, USER_PASS);
  return {
    employees,
    control: employees[0],
    target: employees[1],
    capabilityKey,
    username,
    userId: user.id,
    adminToken: admin.accessToken,
    adminUserId: admin.user?.id ?? null,
    userToken: targetLogin.accessToken,
  };
}

// 清理：每个视口跑完删除本视口创建的业务用户/员工/能力（收藏/授权/版本随 FK 级联）。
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
      await dbQuery(`DELETE FROM "employee_favorite" WHERE "employee_id" = ANY($1::uuid[])`, [employeeIds]);
      await dbQuery(`DELETE FROM "employee_grant" WHERE "employee_id" = ANY($1::uuid[])`, [employeeIds]);
      await dbQuery(`DELETE FROM "employee" WHERE "id" = ANY($1::uuid[])`, [employeeIds]);
    }
    if (username) {
      await dbQuery(`DELETE FROM "employee_favorite" WHERE "user_id" = (SELECT "id" FROM "users" WHERE "username" = $1)`, [username]);
      await dbQuery(`DELETE FROM "employee_grant_request" WHERE "user_id" = (SELECT "id" FROM "users" WHERE "username" = $1)`, [username]);
      await dbQuery(`DELETE FROM "employee_grant" WHERE "user_id" = (SELECT "id" FROM "users" WHERE "username" = $1)`, [username]);
      await dbQuery(`DELETE FROM "users" WHERE "username" = $1`, [username]);
    }
    if (capabilityKey) {
      await dbQuery(`DELETE FROM "capabilities" WHERE "key" = $1`, [capabilityKey]);
    }
    console.log(`[employee-favorites-v1] cleanup done: employees=${employeeIds.length} user=${username ?? '-'}`);
  } catch (err) {
    console.warn(`[employee-favorites-v1] cleanup failed (best-effort): ${String(err)}`);
  }
}

test.afterEach(async () => {
  await cleanupFixtures();
});

test('员工收藏与置顶真栈 L4：目录星标 → 我的员工置顶 → 刷新持久化 → 取消恢复', async (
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
    employees: [],
    username: '',
    userId: 0,
    adminUsername: ADMIN_USER,
    initialDeskOrder: [],
    favoritedDeskOrder: [],
    restoredDeskOrder: [],
    screenshots: [],
    pageTexts: {},
    gaps: [],
    pageErrors: [],
  };
  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));
  await page.addInitScript(() => {
    localStorage.setItem('autoflow-lang', 'zh');
  });

  // ── E1 真 API 前置 + 真 PG 回读 ───────────────────────────────────────────
  const p = await provisionAsAdmin(request, ev, ev.runTag);
  ev.employees = p.employees;
  ev.username = p.username;
  ev.userId = p.userId;
  CLEANUP.employeeIds = p.employees.map((employee) => employee.id);
  CLEANUP.username = p.username;
  CLEANUP.capabilityKey = p.capabilityKey;

  const userDb = await dbUserByUsername(p.username);
  expect(userDb?.id, '真 PG 业务用户 A 存在').toBe(p.userId);
  expect(userDb?.role, '业务用户 A 角色 user').toBe('user');
  expect(userDb?.isActive, '业务用户 A active').toBe(true);
  for (const fixture of p.employees) {
    const employeeDb = await dbEmployee(fixture.id);
    expect(employeeDb?.status, `真 PG 员工 ${fixture.name} 应为 published`).toBe('published');
    expect(employeeDb?.currentVersionId, `真 PG 员工 ${fixture.name} currentVersion`)
      .toBe(fixture.versionId);
  }
  const grantsBefore = await dbGrantRowsFor(p.employees.map((employee) => employee.id), p.userId);
  expect(grantsBefore.length, 'E1 A 应有 2 条 active grant').toBe(2);
  expect(grantsBefore.every((grant) => grant.status === 'active'), 'E1 grant 均 active').toBe(true);
  const favoritesBefore = await dbFavoriteRows(p.userId);
  expect(favoritesBefore.length, 'E1 初始不应有收藏行').toBe(0);
  const deskBefore = await deskList(request, p.userToken);
  expect(deskBefore.data.map((row) => row.employeeId), 'E1 desk 初始顺序 [对照, 目标]')
    .toEqual([p.control.id, p.target.id]);
  expect(deskBefore.data.every((row) => row.favorite === false), 'E1 desk 初始 favorite=false')
    .toBe(true);
  const dirBefore = await directoryItem(request, p.userToken, p.target.id, p.target.name);
  expect(dirBefore?.favorite, 'E1 目录目标初始 favorite=false').toBe(false);
  ev.initialDeskOrder = deskBefore.data.map((row) => row.name);
  ev.dbAssertions.afterProvision = {
    user: userDb,
    employees: p.employees,
    grants: grantsBefore,
  };
  ev.apiAssertions.provision = {
    employees: p.employees, capabilityKey: p.capabilityKey, username: p.username,
    userId: p.userId, initialDeskOrder: ev.initialDeskOrder,
  };
  log(ev, `E1 ready: employees=${p.employees.map((e) => e.id).join(',')}, user=${p.userId}`);

  // ── E2 A 真 UI：工作台 → 发现员工 → 搜索目标 → 星标 ───────────────────────
  await browserLogin(page, p.username, USER_PASS);
  await page.goto('/workbench');
  await openWorkbenchRailIfNeeded(page);
  await expect(workbenchRow(page, p.control.name), 'E2「我的员工」应对照员工可见')
    .toBeVisible({ timeout: 20_000 });
  await expect(workbenchRow(page, p.target.name), 'E2「我的员工」应目标员工可见')
    .toBeVisible({ timeout: 20_000 });
  await expectFavoriteState(workbenchFavoriteButton(workbenchRow(page, p.target.name)), false,
    'E2 星标前「我的员工」目标应为未收藏');
  expect(await workbenchOrder(page), 'E2 初始「我的员工」顺序 [对照, 目标]')
    .toEqual([p.control.name, p.target.name]);

  const targetRow = await openDirectoryTarget(page, p.target.name);
  await expectFavoriteState(directoryFavoriteButton(targetRow), false, 'E2 星标前目录目标应为未收藏');

  // ── UI-FAVORITE-E2-BEGIN ──
  const favoriteResponsePromise = waitFavoriteResponse(page, p.target.id, 'PUT');
  await directoryFavoriteButton(targetRow).click();
  // ── UI-FAVORITE-E2-END ──
  const favoritedButton = directoryFavoriteButton(await ensureDirectoryRow(page, p.target.name));
  await expectFavoriteState(favoritedButton, true, 'E2 目录星标后星标态应可见');
  // 反假绿变异体只改本地 DOM 星标态；正常路径不会有该标记。
  const localMutant = await favoritedButton.getAttribute('data-favorite-mutant') === 'local-only';
  ev.pageTexts.directoryFavorited = (await page.getByTestId('employee-directory-drawer')
    .innerText()).slice(0, 2000);
  await shot(page, ev, '1-directory-favorited');
  log(ev, 'E2 done: 目录目标已星标');

  const favoriteResponse = await Promise.race([
    favoriteResponsePromise,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 8_000)),
  ]);
  // 响应体必须在页面 reload 前解析：导航后 Playwright 可能不再保留上一文档的 body。
  const favoriteBody = favoriteResponse
    ? await unwrap<FavoriteResponseDto>(favoriteResponse)
    : null;

  // ── E3 关闭抽屉 → 我的员工置顶 → 刷新持久化（反假绿锚点）──────────────────
  await closeDiscoverDrawer(page);
  await openWorkbenchRailIfNeeded(page);
  // 变异体本地假星标不会触发服务端排序；先跳到刷新锚点，让红发生在「持久化」这一条。
  let deskBeforeFavorite: DeskListDto | null = null;
  if (!localMutant) {
    await expectFavoriteState(workbenchFavoriteButton(workbenchRow(page, p.target.name)), true,
      'E3 关闭抽屉后「我的员工」目标应星标');
    await expectWorkbenchFirst(page, p.target.name, 'E3 关闭抽屉后目标员工应置顶');
    deskBeforeFavorite = await deskList(request, p.userToken);
    expect(deskBeforeFavorite.data.map((row) => row.employeeId), 'E3 desk 收藏后顺序 [目标, 对照]')
      .toEqual([p.target.id, p.control.id]);
    expect(deskBeforeFavorite.data[0].favorite, 'E3 desk 首行 favorite=true').toBe(true);
    ev.favoritedDeskOrder = deskBeforeFavorite.data.map((row) => row.name);
  }

  await page.reload();
  await openWorkbenchRailIfNeeded(page);
  await expectFavoriteState(workbenchFavoriteButton(workbenchRow(page, p.target.name)), true,
    '反假绿锚点：刷新后「我的员工」目标仍应为星标（服务端持久化）');
  await expectWorkbenchFirst(page, p.target.name,
    '反假绿锚点：刷新后目标员工应仍置顶（服务端持久化）');
  const deskAfterReload = await deskList(request, p.userToken);
  expect(deskAfterReload.data.map((row) => row.employeeId), '刷新后 desk 顺序仍 [目标, 对照]')
    .toEqual([p.target.id, p.control.id]);
  const favoritesAfter = await dbFavoriteRows(p.userId, p.target.id);
  expect(favoritesAfter.length, 'E3 真 PG employee_favorite 应 1 行').toBe(1);
  expect(favoritesAfter[0].employeeId, 'E3 收藏行 employeeId 正确').toBe(p.target.id);
  const dirFavorited = await directoryItem(request, p.userToken, p.target.id, p.target.name);
  expect(dirFavorited?.favorite, 'E3 目录 favorite=true').toBe(true);
  expect(favoriteResponse, 'E2 星标 UI 必须发出 PUT 请求').not.toBeNull();
  if (favoriteResponse && favoriteBody) {
    expect([200, 201],
      `PUT favorite: status=${favoriteResponse.status()} body=${JSON.stringify(favoriteBody)}`)
      .toContain(favoriteResponse.status());
    expect(favoriteBody.employeeId, 'PUT 响应 employeeId').toBe(p.target.id);
    expect(favoriteBody.favorite, 'PUT 响应 favorite=true').toBe(true);
    ev.apiAssertions.favorite = { status: favoriteResponse.status(), response: favoriteBody };
  }
  if (deskBeforeFavorite) {
    ev.apiAssertions.deskBeforeFavorite = {
      order: deskBeforeFavorite.data.map((row) => row.name),
      favorites: deskBeforeFavorite.data.map((row) => row.favorite),
    };
  }
  ev.apiAssertions.deskAfterReload = {
    order: deskAfterReload.data.map((row) => row.name),
    favorites: deskAfterReload.data.map((row) => row.favorite),
  };
  ev.apiAssertions.directoryAfterFavorite = dirFavorited;
  ev.dbAssertions.afterFavorite = { favorites: favoritesAfter };
  await shot(page, ev, '2-workbench-pinned');
  log(ev, 'E3 done: 关闭抽屉置顶 + 刷新持久化 + 真 PG 1 行');

  // ── E4 再开抽屉取消星标 → 我的员工恢复原顺序 → 真 PG 0 行 ────────────────
  const targetRowAgain = await openDirectoryTarget(page, p.target.name);
  await expectFavoriteState(directoryFavoriteButton(targetRowAgain), true,
    'E4 取消前目录目标应为星标');
  const unfavoriteResponsePromise = waitFavoriteResponse(page, p.target.id, 'DELETE');
  await directoryFavoriteButton(targetRowAgain).click();
  const unfavoriteResponse = await unfavoriteResponsePromise;
  const unfavoriteBody = unfavoriteResponse
    ? await unwrap<FavoriteResponseDto>(unfavoriteResponse)
    : null;
  expect(unfavoriteResponse, 'E4 取消星标 UI 必须发出 DELETE 请求').not.toBeNull();
  if (unfavoriteResponse && unfavoriteBody) {
    expect([200, 201],
      `DELETE favorite: status=${unfavoriteResponse.status()} body=${JSON.stringify(unfavoriteBody)}`)
      .toContain(unfavoriteResponse.status());
    expect(unfavoriteBody.employeeId, 'DELETE 响应 employeeId').toBe(p.target.id);
    expect(unfavoriteBody.favorite, 'DELETE 响应 favorite=false').toBe(false);
    ev.apiAssertions.unfavorite = { status: unfavoriteResponse.status(), response: unfavoriteBody };
  }
  await expectFavoriteState(
    directoryFavoriteButton(await ensureDirectoryRow(page, p.target.name)), false,
    'E4 取消后目录星标态应消失',
  );
  ev.pageTexts.directoryUnfavorited = (await page.getByTestId('employee-directory-drawer')
    .innerText()).slice(0, 2000);

  await closeDiscoverDrawer(page);
  await openWorkbenchRailIfNeeded(page);
  await expectFavoriteState(workbenchFavoriteButton(workbenchRow(page, p.target.name)), false,
    'E4 取消后「我的员工」目标应为未收藏');
  await expectWorkbenchFirst(page, p.control.name, 'E4 取消收藏后「我的员工」应恢复对照员工第一');
  const deskRestored = await deskList(request, p.userToken);
  expect(deskRestored.data.map((row) => row.employeeId), 'E4 desk 恢复顺序 [对照, 目标]')
    .toEqual([p.control.id, p.target.id]);
  const dirRestored = await directoryItem(request, p.userToken, p.target.id, p.target.name);
  expect(dirRestored?.favorite, 'E4 目录 favorite=false').toBe(false);
  const favoritesRestored = await dbFavoriteRows(p.userId, p.target.id);
  expect(favoritesRestored.length, 'E4 真 PG employee_favorite 应 0 行').toBe(0);
  ev.restoredDeskOrder = deskRestored.data.map((row) => row.name);
  ev.apiAssertions.deskRestored = {
    order: ev.restoredDeskOrder,
    favorites: deskRestored.data.map((row) => row.favorite),
  };
  ev.apiAssertions.directoryAfterUnfavorite = dirRestored;
  ev.dbAssertions.afterUnfavorite = { favorites: favoritesRestored };
  ev.pageTexts.workbenchRestored = (await workbenchSection(page).innerText()).slice(0, 1600);
  await shot(page, ev, '3-workbench-restored');
  log(ev, 'E4 done: 取消星标 + 我的员工恢复原顺序 + 真 PG 0 行');

  // ── 证据收尾 ─────────────────────────────────────────────────────────────
  ev.gaps.push(
    '本旅程未启动执行器/LLM：只证明业务用户从真 UI 目录星标/取消星标、我的员工置顶与'
    + '取消后恢复、真 PG 持久化；不证明真实 LLM 会话（契约 §5 非目标）。员工/用户/授权'
    + '为真 API 前置创建；星标与我的员工读取为真 UI。',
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
