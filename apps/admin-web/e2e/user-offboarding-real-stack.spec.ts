/**
 * 员工离职治理 v1 · 真栈浏览器 L4 旅程（切片 D）。
 * Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis；不启动 LLM/执行器。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium。手工执行：
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *   cd apps/admin-api && npm run build          # dist 需含 POST /api/users/:id/offboard
 *   export ACF_ADMIN_USERNAME='acf-offboard-admin-...'
 *   export ACF_ADMIN_PASSWORD='<一次性临时 ADMIN 口令>'
 *   node artifacts/verification/user-offboarding-v1/browser/temp-admin.mjs create
 *   cd apps/admin-web && npx playwright test \
 *     -c scripts/playwright.user-offboarding.config.ts
 *   node artifacts/verification/user-offboarding-v1/browser/temp-admin.mjs delete
 *
 * ## 旅程（契约 docs/plan/user-offboarding-v1.md §2.4）
 *   D1 真 API 前置：能力 → 员工 → 草稿版本 → 发布 → 目标业务用户 + 一条 active
 *      grant + 一个 personal 节点（目标用户登录后 `/api/nodes/register`）；
 *      API + 真 PG 回读（employee/version/user/grant/node）。
 *   D2 ADMIN 真 UI 登录 → 用户管理页 → 搜索目标行 →「离职处理」→ 弹窗影响说明
 *      （账号停用 / 会话失效 / 授权撤销 / 节点脱管 / 线程关闭）；截图。
 *   D3 弹窗确认离职 ⇒ toast 含计数、目标行状态变「已禁用」；真 DB：user inactive、
 *      sessionVersion+1、grant revoked、personal 节点 orphaned、`user.offboard`
 *      审计 1 行（detail 四类计数 + reason，无密码/令牌）；截图。
 *   D4 目标用户原密码登录 ⇒ 失败（页面常驻错误块显示禁用；API ACCOUNT_INACTIVE）；
 *      截图。
 *   双视口 desktop/narrow 各跑一遍；每视口截图 ≤3（合计 ≤6）+ evidence JSON。
 *
 * ## 反假绿（契约 §4）
 *   把 D3 的「弹窗确认」临时改成 API 直提交（见 `UI-CONFIRM-D3` 标记块），
 *   「弹窗确认后应关闭 / 目标行状态应变为已禁用 / 成功 toast」断言必须转红；
 *   `cp` 逐字还原、sha256 一致后复跑双视口必须全绿。产物见
 *   browser/anti-false-green.json。
 *
 * ## 边界
 *   不启动执行器/LLM：本旅程只证明 ADMIN 可对业务用户执行离职并产生真
 *   PG/真审计副作用、该用户随后无法登录；不证明线程关闭之外的执行器中止、
 *   通知/交接/硬删除（契约 §5 非目标）。业务用户与节点为真 API 前置创建
 *   （账号导入不在本程）；ADMIN 登录、用户管理页、离职弹窗、确认动作均走真 UI。
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect, test, type Page, type APIRequestContext,
} from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3114';
const WEB_BASE = process.env.ACF_WEB_BASE ?? 'http://127.0.0.1:5181';
// 本机 dev 库 admin 口令与 .env 历史不一致：口令由进程 env 注入，临时 ADMIN 由
// run 脚本（browser/temp-admin.mjs）在库外一次性创建/删除，不写进仓库。
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD
  ?? process.env.E2E_INITIAL_ADMIN_PASSWORD
  ?? 'admin123';
// D1 业务用户口令：创建时写入，D4 用同一口令证明「原密码也登不进」。
const USER_PASS = process.env.ACF_OFFBOARD_USER_PASSWORD ?? 'Offboard2@123456';
const OFFBOARD_REASON = 'R346 真栈验收：组织调整（browser L4）';

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(E2E_DIR, '..', '..', '..');
const API_DIR = join(REPO_ROOT, 'apps', 'admin-api');
const SHOT_DIR = join(
  REPO_ROOT, 'artifacts', 'verification', 'user-offboarding-v1', 'browser',
);
const RUN_TAG = process.env.ACF_OFFBOARD_RUN_TAG ??
  `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

// ── 真 UI 文案（users.zh.ts 的 users.offboard.* / users.status.*）──────────────
const OFFBOARD_TRIGGER = '离职处理';
const OFFBOARD_CONFIRM = '确认离职';
const OFFBOARD_TITLE_PREFIX = '离职处理 — ';
const DISABLED_TAG = '已禁用';
const ACTIVE_TAG = '正常';
const LOGIN_INACTIVE_TEXT = '账号已被禁用';
const IMPACT_TEXTS = [
  '账号立即停用',
  '在途登录会话与 API-Key 立即失效',
  '撤销全部员工授权',
  '个人节点转待处置',
  '关闭在途员工线程',
];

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
  sessionVersion: number;
}
interface DbGrantRow {
  id: string;
  userId: number;
  status: string;
  revokedAt: Date | string | null;
}
interface DbNodeRow {
  id: string;
  ownerUserId: number;
  capabilityProfile: string;
  status: string;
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

async function dbState(
  userId: number, employeeId: string, versionId: string, grantId: string, nodeId: string,
) {
  const employee = (await dbQuery<DbEmployeeRow>(
    `SELECT "id", "name", "status", "current_version_id" AS "currentVersionId"
       FROM "employee" WHERE "id" = $1`,
    [employeeId],
  ))[0] ?? null;
  const version = (await dbQuery<DbVersionRow>(
    `SELECT "id", "status", "capability_set" AS "capabilitySet"
       FROM "employee_version" WHERE "id" = $1`,
    [versionId],
  ))[0] ?? null;
  const user = (await dbQuery<DbUserRow>(
    `SELECT "id", "username", "role", "isActive", "sessionVersion"
       FROM "users" WHERE "id" = $1`,
    [userId],
  ))[0] ?? null;
  const grant = (await dbQuery<DbGrantRow>(
    `SELECT "id", "user_id" AS "userId", "status", "revoked_at" AS "revokedAt"
       FROM "employee_grant" WHERE "id" = $1`,
    [grantId],
  ))[0] ?? null;
  const node = (await dbQuery<DbNodeRow>(
    `SELECT "id", "owner_user_id" AS "ownerUserId",
            "capability_profile" AS "capabilityProfile", "status"
       FROM "node" WHERE "id" = $1`,
    [nodeId],
  ))[0] ?? null;
  return { employee, version, user, grant, node };
}
async function dbAuditRows(userId: number): Promise<DbAuditRow[]> {
  return dbQuery<DbAuditRow>(
    `SELECT "id", "action", "resourceId", "detail", "userId", "username", "result"
       FROM "audit_logs"
      WHERE "action" = 'user.offboard' AND "resourceId" = $1
      ORDER BY "id" ASC`,
    [String(userId)],
  );
}

// ── 证据 ────────────────────────────────────────────────────────────────────
interface OffboardResponseDto {
  userId: number;
  deactivated: boolean;
  grantsRevoked: number;
  nodesOrphaned: number;
  threadsClosed: number;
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
  capabilityKey: string;
  username: string;
  userId: number;
  grantId: string;
  nodeId: string;
  adminUsername: string;
  pageTexts: Record<string, string>;
  gaps: string[];
  screenshots: string[];
  pageErrors: string[];
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[user-offboarding-v1] ${msg}`);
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
function isNarrow(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1440) <= 768;
}
/** 目标用户所在行：桌面是 antd Table 行，narrow 是移动卡片（MOBILE-CARD-01）。 */
function userRow(page: Page, username: string) {
  return isNarrow(page)
    ? page.locator('.ant-card').filter({ hasText: username }).first()
    : page.locator('.ant-table-row').filter({ hasText: username }).first();
}
/** ADMIN → /users → 搜索目标用户 → 等搜索结果落定 → 返回目标行。 */
async function findUserRow(page: Page, username: string) {
  await page.goto('/users');
  const search = page.getByPlaceholder('搜索用户名或邮箱');
  await expect(search, '用户管理页搜索框应渲染').toBeVisible({ timeout: 20_000 });
  // 关键：目标用户可能本来就在第一页，行会先于搜索请求返回而出现。
  // 若此时立刻点「离职处理」，搜索结果到达会触发 Table 重渲染并卸载行内
  // Dropdown/Modal（组件本地 open state 随卸载丢失），表现为弹窗一闪而过。
  // 因此先等带 search 的 /api/users 响应落定，再给 React 一拍提交。
  const searchResp = page.waitForResponse(
    (r) => r.url().includes('/api/users?') && r.url().includes('search='),
    { timeout: 20_000 },
  );
  await search.fill(username);
  const resp = await searchResp;
  expect(resp.status(), `用户搜索应 200：${await resp.text().catch(() => '')}`).toBe(200);
  await page.waitForTimeout(300);
  const row = userRow(page, username);
  await expect(row, `用户管理页应出现目标行 ${username}`).toBeVisible({ timeout: 20_000 });
  return row;
}
/** 打开「离职处理」弹窗（操作列图标菜单 → 菜单项）。 */
async function openOffboardModal(page: Page, username: string) {
  const row = userRow(page, username);
  const trigger = row.getByRole('button', { name: OFFBOARD_TRIGGER });
  await expect(trigger, '目标行应有「离职处理」入口').toBeVisible({ timeout: 15_000 });
  await trigger.click();
  const menuItem = page.locator('.ant-dropdown:visible .ant-dropdown-menu-item')
    .filter({ hasText: OFFBOARD_TRIGGER }).first();
  await expect(menuItem, '「更多」菜单应出现「离职处理」项').toBeVisible({ timeout: 15_000 });
  await menuItem.click();
  const modal = page.locator('.ant-modal:visible')
    .filter({ hasText: `${OFFBOARD_TITLE_PREFIX}${username}` }).first();
  await expect(modal, '离职影响说明弹窗应打开').toBeVisible({ timeout: 15_000 });
  // antd Modal 有缩放/淡入动画：等动画结束再截图，避免半开状态。
  await page.waitForTimeout(400);
  return modal;
}
/** 反假绿变异锚点：正常路径绝不调用这个函数。 */
export async function apiOffboardDirect(
  request: APIRequestContext,
  p: Provisioned,
  ev: Evidence,
): Promise<OffboardResponseDto> {
  const resp = await request.post(`${API_BASE}/api/users/${p.userId}/offboard`, {
    headers: { Authorization: `Bearer ${p.adminToken}` },
    data: { reason: OFFBOARD_REASON },
  });
  expect(resp.status(), `mutant offboard: ${await resp.text().catch(() => '')}`).toBe(200);
  log(ev, 'ANTI-FALSE-GREEN MUTANT: D3 直提交 API，绕过离职弹窗确认');
  return unwrap<OffboardResponseDto>(resp);
}

interface Provisioned {
  employeeId: string;
  employeeName: string;
  versionId: string;
  capabilityKey: string;
  username: string;
  userId: number;
  grantId: string;
  nodeId: string;
  adminToken: string;
  adminUserId: number | null;
  userToken: string;
}

/** D1：真 API 前置（能力 → 员工 → 草稿版本 → 发布 → 目标用户 + grant + personal 节点）。 */
async function provisionAsAdmin(
  request: APIRequestContext, ev: Evidence, suffix: string,
): Promise<Provisioned> {
  const admin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
  const hdr = { Authorization: `Bearer ${admin.accessToken}` };
  const label = slug(ev.project);
  const prefix = `offb-${label}-${suffix}`;
  const employeeName = `${prefix}-emp`;
  const username = `${prefix}-user`;
  const capabilityKey = `offboard.${label}.${suffix}`;

  // 1) 能力：发布版本的能力集非空且 key 真实存在。
  const capResp = await request.post(`${API_BASE}/api/capabilities`, {
    headers: hdr,
    data: {
      key: capabilityKey,
      kind: 'skill',
      label: '离职治理验收只读能力',
      visibility: 'global',
      manifest: { name: capabilityKey, description: 'R346 真栈验收能力' },
    },
  });
  expect(capResp.status(), `create capability: ${await capResp.text().catch(() => '')}`)
    .toBe(201);

  // 2) 员工。
  const empResp = await request.post(`${API_BASE}/api/employees`, {
    headers: hdr,
    data: { name: employeeName, title: '离职治理验收工位' },
  });
  expect(empResp.status(), `create employee: ${await empResp.text().catch(() => '')}`).toBe(201);
  const employee = await unwrap<{ id: string }>(empResp);
  log(ev, `employee ready: ${employee.id}`);

  // 3) 草稿版本 + 发布（工作台/授权要求员工 published 且 currentVersion published）。
  const draftResp = await request.post(`${API_BASE}/api/employees/${employee.id}/versions`, {
    headers: hdr,
    data: {
      personaPrompt: '[r346] 你是离职治理验收员工，只做只读能力演示。',
      capabilitySet: [capabilityKey],
      changelog: 'R346 离职治理真栈验收初版',
    },
  });
  expect(draftResp.status(), `create draft: ${await draftResp.text().catch(() => '')}`).toBe(201);
  const draft = await unwrap<{ id: string }>(draftResp);
  const pubResp = await request.post(
    `${API_BASE}/api/employees/${employee.id}/versions/${draft.id}/publish`,
    { headers: hdr, data: { changelog: 'R346 离职治理真栈验收发布' } },
  );
  expect(pubResp.status(), `publish: ${await pubResp.text().catch(() => '')}`).toBe(201);
  const published = await unwrap<{ id: string; status: string }>(pubResp);
  expect(published.status).toBe('published');
  log(ev, `version published: ${published.id}`);

  // 4) 目标业务用户（已知测试口令，D4 用原密码证明登录失败）。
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

  // 5) 一条 active grant。
  const grantResp = await request.post(`${API_BASE}/api/employees/${employee.id}/grants`, {
    headers: hdr,
    data: { principalKind: 'user', userId: user.id, capabilitySubset: [] },
  });
  expect(grantResp.status(), `create grant user=${user.id}: ${await grantResp.text().catch(() => '')}`)
    .toBe(201);
  const grant = await unwrap<{ id: string; status: string }>(grantResp);
  expect(grant.status).toBe('active');
  log(ev, `grant ready: ${grant.id} active`);

  // 6) personal 节点：目标用户登录后走真注册接口（DB 必须落真实行）。
  const targetLogin = await apiLogin(request, username, USER_PASS);
  const nodeResp = await request.post(`${API_BASE}/api/nodes/register`, {
    headers: { Authorization: `Bearer ${targetLogin.accessToken}` },
    data: {
      deviceFingerprint: `${prefix}-device`,
      machineToken: `${prefix}-machine-token`,
      clientVersion: 'r346-browser',
    },
  });
  expect(nodeResp.status(), `register node: ${await nodeResp.text().catch(() => '')}`).toBe(201);
  const node = await unwrap<{ id: string; capabilityProfile: string; status: string }>(nodeResp);
  expect(node.capabilityProfile, '注册接口应生成 personal 节点').toBe('personal');
  expect(node.status).toBe('online');
  log(ev, `personal node ready: ${node.id} status=${node.status}`);

  return {
    employeeId: employee.id,
    employeeName,
    versionId: published.id,
    capabilityKey,
    username,
    userId: user.id,
    grantId: grant.id,
    nodeId: node.id,
    adminToken: admin.accessToken,
    adminUserId: admin.user?.id ?? null,
    userToken: targetLogin.accessToken,
  };
}

/** D3 正常路径：弹窗内填写 reason 后点「确认离职」（反假绿时被整体替换）。 */
async function confirmOffboardViaUi(
  page: Page, p: Provisioned, ev: Evidence,
): Promise<OffboardResponseDto> {
  const modal = page.locator('.ant-modal:visible')
    .filter({ hasText: `${OFFBOARD_TITLE_PREFIX}${p.username}` }).first();
  const reasonInput = modal.locator('textarea');
  await expect(reasonInput, '离职弹窗应有 reason 输入框').toBeVisible({ timeout: 10_000 });
  await reasonInput.fill(OFFBOARD_REASON);

  const postOffboard = page.waitForResponse(
    (r) => r.url().includes(`/api/users/${p.userId}/offboard`)
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await modal.getByRole('button', { name: OFFBOARD_CONFIRM }).click();
  const resp = await postOffboard;
  expect(resp.status(), `UI 离职应 200：${await resp.text().catch(() => '')}`).toBe(200);
  const body = await unwrap<OffboardResponseDto>(resp);
  const posted = JSON.parse(resp.request().postData() ?? '{}') as { reason?: string };
  expect(posted.reason, 'POST 载荷 reason 必须等于弹窗输入').toBe(OFFBOARD_REASON);
  ev.apiAssertions.offboard = { status: resp.status(), request: posted, response: body };
  return body;
}

test('员工离职治理 v1 真栈 L4：ADMIN UI 离职 → 状态/真库副作用 → 目标用户登录失败', async (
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
    grantId: '',
    nodeId: '',
    adminUsername: ADMIN_USER,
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
  ev.grantId = p.grantId;
  ev.nodeId = p.nodeId;

  const provisionDb = await dbState(
    p.userId, p.employeeId, p.versionId, p.grantId, p.nodeId,
  );
  expect(provisionDb.employee?.status, '真 PG 员工应为 published').toBe('published');
  expect(provisionDb.employee?.currentVersionId, '真 PG 员工应指向已发布版本')
    .toBe(p.versionId);
  expect(provisionDb.version?.status, '真 PG 版本应为 published').toBe('published');
  expect(provisionDb.version?.capabilitySet, '真 PG 版本能力集应含验收能力')
    .toContain(p.capabilityKey);
  expect(provisionDb.user?.username, '真 PG 目标用户存在').toBe(p.username);
  expect(provisionDb.user?.role, '真 PG 目标用户角色 user').toBe('user');
  expect(provisionDb.user?.isActive, 'D1 目标用户应 active').toBe(true);
  expect(provisionDb.grant?.status, 'D1 grant 应 active').toBe('active');
  expect(Number(provisionDb.grant?.userId), 'D1 grant 归属目标用户').toBe(p.userId);
  expect(provisionDb.node?.capabilityProfile, 'D1 节点 profile 应 personal').toBe('personal');
  expect(provisionDb.node?.status, 'D1 节点应 online').toBe('online');
  expect(Number(provisionDb.node?.ownerUserId), 'D1 节点归属目标用户').toBe(p.userId);
  ev.dbAssertions.afterProvision = provisionDb;
  ev.apiAssertions.provision = {
    employeeId: p.employeeId,
    employeeName: p.employeeName,
    versionId: p.versionId,
    capabilityKey: p.capabilityKey,
    username: p.username,
    userId: p.userId,
    grantId: p.grantId,
    nodeId: p.nodeId,
  };
  log(ev, `D1 ready: employee=${p.employeeId}, user=${p.userId}, grant=${p.grantId}, node=${p.nodeId}`);

  // ── D2 ADMIN 真 UI：登录 → 用户管理页 → 目标行 → 离职弹窗影响说明 ───────────
  await browserLogin(page, ADMIN_USER, ADMIN_PASS);
  const row = await findUserRow(page, p.username);
  await expect(row, 'D2 离职前目标行应为正常状态').toContainText(ACTIVE_TAG);
  const modal = await openOffboardModal(page, p.username);

  await expect(modal).toContainText(`「${p.username}」将立即停用`);
  for (const text of IMPACT_TEXTS) {
    await expect(modal, `离职弹窗影响说明应包含「${text}」`).toContainText(text);
  }
  const modalText = await modal.innerText();
  expect(modalText, '影响说明应提到授权').toMatch(/授权/);
  expect(modalText, '影响说明应提到节点').toMatch(/节点/);
  expect(modalText, '影响说明应提到线程').toMatch(/线程/);
  expect(modalText, '影响说明应说明账号停用').toMatch(/停用/);
  ev.pageTexts.modal = modalText.slice(0, 1600);
  await shot(page, ev, '1-offboard-modal');
  log(ev, 'D2 done: ADMIN 用户管理页离职弹窗影响说明可见');

  // ── D3 弹窗确认：toast 计数 + 行状态已禁用 + 真 DB 副作用 + 审计 ────────────
  // ── UI-CONFIRM-D3-BEGIN ──
  const offboardResult = await confirmOffboardViaUi(page, p, ev);
  // ── UI-CONFIRM-D3-END ──
  expect(offboardResult.userId, '离职响应 userId').toBe(p.userId);
  expect(offboardResult.deactivated, '首次离职 deactivated=true').toBe(true);
  expect(offboardResult.grantsRevoked, '回收 active grant 数应为 1').toBe(1);
  expect(offboardResult.nodesOrphaned, 'personal 节点脱管数应为 1').toBe(1);
  expect(offboardResult.threadsClosed, '线程关闭数应为 0（D1 未 seed 线程）').toBe(0);

  // 反假绿核心断言：只有 UI 确认成功才会关窗并刷新行状态。
  await expect(modal, '弹窗确认后应关闭（反假绿锚点）').toBeHidden({ timeout: 15_000 });
  await expect(row, '目标行状态应变为已禁用（反假绿锚点）')
    .toContainText(DISABLED_TAG, { timeout: 20_000 });
  await expect(row.getByRole('button', { name: OFFBOARD_TRIGGER }),
    '已禁用行的离职入口应 disabled').toBeDisabled();

  const doneToast = page.locator('.ant-message-notice')
    .filter({ hasText: `已对「${p.username}」执行离职处理` }).first();
  await expect(doneToast, '离职成功 toast 应出现（反假绿锚点）')
    .toBeVisible({ timeout: 15_000 });
  const expectedCounts = '回收员工授权 1 项、个人节点转待处置 1 个、关闭员工线程 0 个';
  await expect(doneToast, 'toast 应包含逐项计数（反假绿锚点）').toContainText(expectedCounts);

  ev.pageTexts.afterOffboard = (await row.innerText()).slice(0, 1200);
  await shot(page, ev, '2-offboard-done');
  log(ev, 'D3a done: toast 计数 + 目标行已禁用');

  const afterDb = await dbState(
    p.userId, p.employeeId, p.versionId, p.grantId, p.nodeId,
  );
  expect(afterDb.user?.isActive, 'D3 真 DB 用户应 inactive').toBe(false);
  expect(afterDb.user?.sessionVersion, 'D3 真 DB sessionVersion 应 +1')
    .toBe((provisionDb.user?.sessionVersion ?? 0) + 1);
  expect(afterDb.grant?.status, 'D3 真 DB grant 应 revoked').toBe('revoked');
  expect(afterDb.grant?.revokedAt, 'D3 真 DB grant revokedAt 非空').toBeTruthy();
  expect(afterDb.node?.status, 'D3 真 DB personal 节点应 orphaned').toBe('orphaned');
  expect(afterDb.employee?.status, 'D3 员工自身状态不应被离职改动').toBe('published');
  ev.dbAssertions.afterOffboard = afterDb;

  const audits = await dbAuditRows(p.userId);
  expect(audits.length, 'D3 真审计 user.offboard 应恰好 1 行').toBe(1);
  const detail = audits[0].detail ?? {};
  expect(detail.deactivated, '审计 detail.deactivated').toBe(true);
  expect(detail.grantsRevoked, '审计 detail.grantsRevoked').toBe(1);
  expect(detail.nodesOrphaned, '审计 detail.nodesOrphaned').toBe(1);
  expect(detail.threadsClosed, '审计 detail.threadsClosed').toBe(0);
  expect(detail.reason, '审计 detail.reason 应为弹窗填写值').toBe(OFFBOARD_REASON);
  expect(audits[0].username, '审计 actor username 应为临时 ADMIN').toBe(ADMIN_USER);
  if (p.adminUserId !== null) {
    expect(Number(audits[0].userId), '审计 actor userId 应为临时 ADMIN').toBe(p.adminUserId);
  }
  const auditJson = JSON.stringify(detail);
  expect(auditJson, '审计 detail 不得含密码').not.toContain(USER_PASS);
  expect(auditJson, '审计 detail 不得含令牌').not.toContain('machine-token');
  expect(detail).not.toHaveProperty('password');
  expect(detail).not.toHaveProperty('token');
  ev.dbAssertions.offboardAudit = audits;
  log(ev, 'D3 done: DB user inactive / grant revoked / node orphaned / audit 1 行');

  // ── D4 目标用户原密码登录：失败（页面禁用提示 + API ACCOUNT_INACTIVE）────────
  const loginContext = await browser.newContext({
    baseURL: WEB_BASE,
    viewport: page.viewportSize() ?? undefined,
  });
  const loginPage = await loginContext.newPage();
  const loginPageErrors: Error[] = [];
  loginPage.on('pageerror', (e) => loginPageErrors.push(e));
  try {
    await loginPage.addInitScript(() => {
      localStorage.setItem('autoflow-lang', 'zh');
    });
    await loginPage.goto('/login');
    await loginPage.locator('input[autocomplete="username"]').fill(p.username);
    await loginPage.locator('input[autocomplete="current-password"]').fill(USER_PASS);
    await loginPage.locator('form button[type="submit"], button[type="submit"]').click();

    const errorAlert = loginPage.locator('.ant-alert-error').first();
    await expect(errorAlert, '原密码登录应显示页内禁用/失败提示').toBeVisible({ timeout: 20_000 });
    await expect(errorAlert).toContainText(LOGIN_INACTIVE_TEXT);
    await expect(loginPage).toHaveURL(/\/login/, { timeout: 5_000 });
    ev.pageTexts.loginBlocked = (await loginPage.locator('body').innerText()).slice(0, 1200);
    await shot(loginPage, ev, '3-login-blocked');
    expect(loginPageErrors, loginPageErrors.join('\n')).toEqual([]);
  } finally {
    await loginContext.close().catch(() => undefined);
  }

  const apiLoginResp = await request.post(`${API_BASE}/api/auth/login`, {
    data: { username: p.username, password: USER_PASS },
  });
  const apiLoginBody = await apiLoginResp.json().catch(() => ({})) as {
    errorCode?: string;
    message?: string;
    data?: { accessToken?: string };
  };
  // 契约 §2.4 写 403；现有 auth 错误目录 ACCOUNT_INACTIVE=401。按真实 auth
  // 错误码断言（C3「以真实 auth 错误码为准」），并在 evidence 记录实际值。
  expect([401, 403], `D4 登录应被拒，实际 ${apiLoginResp.status()}`)
    .toContain(apiLoginResp.status());
  expect(apiLoginBody.errorCode, 'D4 错误码应为 ACCOUNT_INACTIVE').toBe('ACCOUNT_INACTIVE');
  expect(apiLoginBody.message ?? '', 'D4 错误文案应说明账号禁用').toContain(LOGIN_INACTIVE_TEXT);
  expect(apiLoginBody.data?.accessToken, 'D4 不得签发 accessToken').toBeFalsy();
  ev.apiAssertions.inactiveLogin = {
    status: apiLoginResp.status(),
    errorCode: apiLoginBody.errorCode,
    message: apiLoginBody.message,
    contractSays403: true,
    actualStatus: apiLoginResp.status(),
  };
  log(ev, `D4 done: 页面显示「${LOGIN_INACTIVE_TEXT}」，API ${apiLoginResp.status()} ${apiLoginBody.errorCode}`);

  // ── 证据收尾 ─────────────────────────────────────────────────────────────
  ev.gaps.push(
    '本旅程未启动执行器/LLM：只证明 ADMIN 通过真 UI 完成离职、真 PG 四类副作用'
    + '（账号/授权/节点/审计）与目标用户登录失败；D1 未 seed 员工线程，故 threadsClosed '
    + '为 0 的路径由切片 C 真 PG 覆盖，不在浏览器切片重复。'
    + '业务用户与节点为真 API 前置创建（账号导入不在本程）；ADMIN 登录、用户管理页、'
    + '离职弹窗、确认动作均为真 UI。',
  );
  if (ev.apiAssertions.inactiveLogin
    && (ev.apiAssertions.inactiveLogin as { actualStatus?: number }).actualStatus !== 403) {
    ev.gaps.push(
      '契约 §2.4 写目标用户登录应 403 ACCOUNT_INACTIVE；实测现有 auth 错误目录'
      + '（common/errors/catalog/auth.ts）把 ACCOUNT_INACTIVE 定义为 401，'
      + '本次按真实错误码断言 401，末态与 403 的差异已在 verification 报告中标注。',
    );
  }
  ev.pageErrors = pageErrors.map((e) => String(e));
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
  expect(ev.screenshots.length, '每视口截图 ≤3（双视口合计 ≤6）').toBeLessThanOrEqual(3);
  ev.finishedAt = new Date().toISOString();
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(
    join(SHOT_DIR, `evidence-${slug(testInfo.project.name)}.json`),
    JSON.stringify(ev, null, 2),
  );
});
