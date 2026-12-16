/**
 * 数字员工私人记忆中心 v1 · 真栈浏览器 L4 旅程（切片 D）。
 * Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis；不启动 LLM/执行器。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium。手工执行：
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *   cd apps/admin-api && npm run build          # 旧 dist 没有记忆审计写点
 *   export ACF_ADMIN_USERNAME='acf-memory-admin-...'
 *   export ACF_ADMIN_PASSWORD='<一次性临时 ADMIN 口令>'
 *   node artifacts/verification/employee-memory-center-v1/browser/temp-admin.mjs create
 *   cd apps/admin-web && npx playwright test \
 *     -c scripts/playwright.employee-memory-center.config.ts
 *   node artifacts/verification/employee-memory-center-v1/browser/temp-admin.mjs delete
 *
 * ## 旅程（契约 docs/plan/employee-memory-center-v1.md §2.4）
 *   D1 真 API 前置：能力 → 员工 → 草稿版本 → 发布 → 2 个业务用户 + 各一条
 *      active grant；API + 真 PG 回读（employee/version/users/grants，记忆基线 0 行）。
 *   D2 用户 A 真 UI 登录 → /workbench「我的员工」→ 选中员工 → 点「私人记忆」→
 *      抽屉空态（「还没有记忆」+「只有你能看见这些记忆」）；截图。
 *   D3 A 在 UI 填写中文 + 特殊字符内容、敏感级 internal → 提交 ⇒ toast「已记住」、
 *      抽屉列表出现该内容、total=1；真 DB 1 行 owner=A。
 *   D4 A 搜索：非命中关键词 → 搜索空态；命中关键词 → 只剩命中行；清除 → 恢复；截图。
 *   D5 A 删除：点删除 → 二次确认 → toast「已删除」、空态；真 DB 行删除；真审计
 *      `employee.memory.delete` 1 行且 detail 不含正文/ownerUserId；截图。
 *   D6 新建 browser context 用 B 登录 → 同员工打开抽屉 ⇒ 空态；API/真 DB 均无 B
 *      记忆行，A 的已删行不复现。
 *   双视口 desktop/narrow 各跑一遍；每视口截图 ≤3（合计 ≤6）+ evidence JSON。
 *
 * ## 反假绿（契约 §4）
 *   把 D3 的「抽屉内 UI 填写 + 提交」临时改成 API 直提交（见 `UI-SUBMIT-D3` 标记块），
 *   「抽屉列表出现内容 / total=1」断言必须转红；`cp` 逐字还原、sha256 一致后复跑
 *   必须全绿。产物见 browser/anti-false-green.json。
 *
 * ## 边界
 *   不启动执行器/LLM：本旅程只证明用户可管理自己的私人记忆与落库/审计副作用，
 *   不证明下一轮 LLM 真的读到记忆（R288/R290 已证上下文注入）。业务用户由真 API
 *   前置创建（账号导入不在本程），A/B 的登录、工作台选员工、抽屉查看/新增/搜索/
 *   删除均走真 UI。
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect, test, type Page, type APIRequestContext,
} from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3113';
const WEB_BASE = process.env.ACF_WEB_BASE ?? 'http://127.0.0.1:5180';
// 本机 dev 库 admin 口令与 .env 历史不一致：口令由进程 env 注入，临时 ADMIN 由
// run 脚本（browser/temp-admin.mjs）在库外一次性创建/删除，不写进仓库。
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD
  ?? process.env.E2E_INITIAL_ADMIN_PASSWORD
  ?? 'admin123';
// D1 业务用户口令：创建时写入，A/B 登录同一口令。
const USER_PASS = process.env.ACF_MEMORY_USER_PASSWORD ?? 'MemCenter2@123456';

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(E2E_DIR, '..', '..', '..');
const API_DIR = join(REPO_ROOT, 'apps', 'admin-api');
const SHOT_DIR = join(
  REPO_ROOT, 'artifacts', 'verification', 'employee-memory-center-v1', 'browser',
);
const RUN_TAG = process.env.ACF_MEMORY_CENTER_RUN_TAG ??
  `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

// ── 真 UI 文案（workbench.zh.ts 的 workbench.memory.*）──────────────────────
const EMPTY_TEXT = '还没有记忆';
const EMPTY_SEARCH_TEXT = '没有匹配的记忆';
const ONLY_MINE_TEXT = '只有你能看见这些记忆';
const ADDED_TOAST = '已记住';
const DELETED_TOAST = '已删除';
const DELETE_CONFIRM_TITLE = '删除这条记忆？';
const SENSITIVITY_INTERNAL = '内部';

/** D3 写入内容：中文 + 特殊字符（引号 / 尖括号 / & / % / 反斜杠 / 下划线）。 */
const MEMORY_CONTENT =
  'R345 记忆验收｜客户「远舟」偏好：深色主题 & <加急>，折扣 100% 不变；路径 C:\\temp\\_x';
const SEARCH_HIT = '远舟';
const SEARCH_MISS = '银河不存在XYZ';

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
  userId: number;
  status: string;
}
interface DbMemoryRow {
  id: string;
  employeeId: string;
  ownerUserId: number;
  scope: string;
  content: string;
  sensitivity: string;
  createdAt: Date | string;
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

async function dbMemoryRows(employeeId: string): Promise<DbMemoryRow[]> {
  return dbQuery<DbMemoryRow>(
    `SELECT "id", "employee_id" AS "employeeId", "owner_user_id" AS "ownerUserId",
            "scope", "content", "sensitivity", "created_at" AS "createdAt"
       FROM "memory"
      WHERE "employee_id" = $1
      ORDER BY "created_at" ASC, "id" ASC`,
    [employeeId],
  );
}
async function dbAuditRows(employeeId: string, action: string): Promise<DbAuditRow[]> {
  return dbQuery<DbAuditRow>(
    `SELECT "id", "action", "resourceId", "detail", "userId", "username", "result"
       FROM "audit_logs"
      WHERE "action" = $1 AND "resourceId" = $2
      ORDER BY "id" ASC`,
    [action, employeeId],
  );
}
async function dbProvisionSnapshot(employeeId: string, versionId: string, userIds: number[]) {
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
  const users = await dbQuery<DbUserRow>(
    `SELECT "id", "username", "role", "isActive" FROM "users"
      WHERE "id" = ANY($1::int[]) ORDER BY "id" ASC`,
    [userIds],
  );
  const grants = await dbQuery<DbGrantRow>(
    `SELECT "id", "user_id" AS "userId", "status" FROM "employee_grant"
      WHERE "employee_id" = $1 ORDER BY "user_id" ASC, "granted_at" ASC`,
    [employeeId],
  );
  const memoryCount = ((await dbQuery<{ n: number }>(
    `SELECT count(*)::int AS "n" FROM "memory" WHERE "employee_id" = $1`,
    [employeeId],
  ))[0]?.n) ?? -1;
  return { employee, version, users, grants, memoryCount };
}

// ── 证据 ────────────────────────────────────────────────────────────────────
interface MemoryDto {
  id: string;
  employeeId: string;
  scope: string;
  content: string;
  sensitivity: 'public' | 'internal' | 'sensitive';
  createdAt: string;
}
interface MemoryPageDto {
  data: MemoryDto[];
  total: number;
  page: number;
  pageSize: number;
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
  usernames: string[];
  userIds: number[];
  memoryContent: string;
  memoryId: string;
  pageTexts: Record<string, string>;
  gaps: string[];
  screenshots: string[];
  pageErrors: string[];
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[memory-center-v1] ${msg}`);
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
  const data = await unwrap<{ accessToken: string }>(resp);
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
  // antd Drawer 有滑入动画：等动画结束再截图，否则截图会只拍到半开状态。
  await page.waitForTimeout(500);
}
async function memoryApiList(
  request: APIRequestContext, token: string, employeeId: string, q?: string,
): Promise<MemoryPageDto> {
  const url = new URL(`${API_BASE}/api/employees/${employeeId}/memories`);
  if (q) url.searchParams.set('q', q);
  const resp = await request.get(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(resp.status(), `list memories: ${await resp.text().catch(() => '')}`).toBe(200);
  return unwrap<MemoryPageDto>(resp);
}

// ── 反假绿变异锚点：正常路径绝不调用这个函数 ─────────────────────────────────
export async function apiCreateMemoryDirect(
  request: APIRequestContext,
  p: Provisioned,
  ev: Evidence,
) {
  const resp = await request.post(`${API_BASE}/api/employees/${p.employeeId}/memories`, {
    headers: { Authorization: `Bearer ${p.aToken}` },
    data: { content: MEMORY_CONTENT, sensitivity: 'internal' },
  });
  expect(resp.status(), `mutant create memory: ${await resp.text().catch(() => '')}`).toBe(201);
  log(ev, 'ANTI-FALSE-GREEN MUTANT: D3 直提交 API，绕过抽屉表单提交');
}

/** D3 正常路径：抽屉表单 UI 填写后的提交动作（反假绿时被整体替换）。 */
async function submitMemoryForm(
  page: Page, p: Provisioned, ev: Evidence,
): Promise<MemoryDto> {
  const postMemory = page.waitForResponse(
    (r) => r.url().includes(`/api/employees/${p.employeeId}/memories`)
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await page.getByTestId('employee-memory-submit').click();
  const respMemory = await postMemory;
  expect(respMemory.status(), `UI 提交记忆应 201：${await respMemory.text().catch(() => '')}`)
    .toBe(201);
  const created = await unwrap<MemoryDto>(respMemory);
  const posted = JSON.parse(respMemory.request().postData() ?? '{}') as {
    content?: string; sensitivity?: string; ownerUserId?: unknown;
  };
  expect(posted.content, 'POST 载荷内容必须等于 UI 输入').toBe(MEMORY_CONTENT);
  expect(posted.sensitivity, 'POST 载荷敏感级必须为 internal').toBe('internal');
  expect(posted).not.toHaveProperty('ownerUserId');
  ev.apiAssertions.create = {
    status: respMemory.status(),
    request: posted,
    response: created,
  };
  return created;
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
}

/** D1：真 API 前置（能力 → 员工 → 草稿版本 → 发布 → 2 用户 + 各一条 active grant）。 */
async function provisionAsAdmin(
  request: APIRequestContext, ev: Evidence, suffix: string,
): Promise<Provisioned> {
  const admin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
  const hdr = { Authorization: `Bearer ${admin.accessToken}` };
  const label = slug(ev.project);
  const prefix = `memcen-${label}-${suffix}`;
  const employeeName = `${prefix}-emp`;
  const usernames = [`${prefix}-u1`, `${prefix}-u2`];
  const capabilityKey = `memcenter.${label}.${suffix}`;

  // 1) 能力：发布版本的能力集非空且 key 真实存在。
  const capResp = await request.post(`${API_BASE}/api/capabilities`, {
    headers: hdr,
    data: {
      key: capabilityKey,
      kind: 'skill',
      label: '记忆中心验收只读能力',
      visibility: 'global',
      manifest: { name: capabilityKey, description: 'R345 真栈验收能力' },
    },
  });
  expect(capResp.status(), `create capability: ${await capResp.text().catch(() => '')}`)
    .toBe(201);

  // 2) 员工。
  const empResp = await request.post(`${API_BASE}/api/employees`, {
    headers: hdr,
    data: { name: employeeName, title: '记忆中心验收工位' },
  });
  expect(empResp.status(), `create employee: ${await empResp.text().catch(() => '')}`).toBe(201);
  const employee = await unwrap<{ id: string }>(empResp);
  log(ev, `employee ready: ${employee.id}`);

  // 3) 草稿版本 + 发布（工作台员工列表要求员工 published 且 currentVersion published）。
  const draftResp = await request.post(`${API_BASE}/api/employees/${employee.id}/versions`, {
    headers: hdr,
    data: {
      personaPrompt: '[r345] 你是记忆中心验收员工，只做只读能力演示。',
      capabilitySet: [capabilityKey],
      changelog: 'R345 记忆中心真栈验收初版',
    },
  });
  expect(draftResp.status(), `create draft: ${await draftResp.text().catch(() => '')}`).toBe(201);
  const draft = await unwrap<{ id: string }>(draftResp);
  const pubResp = await request.post(
    `${API_BASE}/api/employees/${employee.id}/versions/${draft.id}/publish`,
    { headers: hdr, data: { changelog: 'R345 记忆中心真栈验收发布' } },
  );
  expect(pubResp.status(), `publish: ${await pubResp.text().catch(() => '')}`).toBe(201);
  const published = await unwrap<{ id: string; status: string }>(pubResp);
  expect(published.status).toBe('published');
  log(ev, `version published: ${published.id}`);

  // 4) 2 个业务用户（已知测试口令，A/B 真 UI 登录）。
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

  // 5) 每人一条 active grant（同员工；capabilitySubset 空 = 不额外收窄）。
  const grantIds: string[] = [];
  for (const userId of userIds) {
    const r = await request.post(`${API_BASE}/api/employees/${employee.id}/grants`, {
      headers: hdr,
      data: { principalKind: 'user', userId, capabilitySubset: [] },
    });
    expect(r.status(), `create grant user=${userId}: ${await r.text().catch(() => '')}`).toBe(201);
    const grant = await unwrap<{ id: string; status: string }>(r);
    expect(grant.status).toBe('active');
    grantIds.push(grant.id);
  }
  log(ev, `grants ready: ${grantIds.length} active`);

  const aLogin = await apiLogin(request, usernames[0], USER_PASS);
  const bLogin = await apiLogin(request, usernames[1], USER_PASS);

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
  };
}

test('员工记忆中心 v1 真栈 L4：A 新增→搜索→删除、B 零可见', async (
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
    usernames: [],
    userIds: [],
    memoryContent: MEMORY_CONTENT,
    memoryId: '',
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

  const provisionDb = await dbProvisionSnapshot(p.employeeId, p.versionId, p.userIds);
  expect(provisionDb.employee?.status, '真 PG 员工应为 published').toBe('published');
  expect(provisionDb.employee?.currentVersionId, '真 PG 员工应指向已发布版本')
    .toBe(p.versionId);
  expect(provisionDb.version?.status, '真 PG 版本应为 published').toBe('published');
  expect(provisionDb.version?.capabilitySet, '真 PG 版本能力集应含验收能力')
    .toContain(p.capabilityKey);
  expect(provisionDb.users.map((u) => u.username).sort(), '真 PG 应有 2 个业务用户')
    .toEqual([...p.usernames].sort());
  expect(provisionDb.users.every((u) => u.role === 'user' && u.isActive), '业务用户均 active')
    .toBe(true);
  expect(provisionDb.grants.map((g) => Number(g.userId)).sort(), '真 PG 应有 2 条授权')
    .toEqual([...p.userIds].sort());
  expect(provisionDb.grants.every((g) => g.status === 'active'), 'D1 授权均 active').toBe(true);
  expect(provisionDb.memoryCount, 'D1 起点记忆基线应为 0 行').toBe(0);
  ev.dbAssertions.afterProvision = provisionDb;
  ev.apiAssertions.provision = {
    employeeId: p.employeeId,
    employeeName: p.employeeName,
    versionId: p.versionId,
    capabilityKey: p.capabilityKey,
    usernames: p.usernames,
    userIds: p.userIds,
  };
  log(ev, `D1 ready: employee=${p.employeeId}, users=${p.userIds.join(',')}`);

  // ── D2 A 真 UI：登录 → 我的员工 → 选中 → 私人记忆抽屉空态 ──────────────────
  await browserLogin(page, p.usernames[0], USER_PASS);
  await page.goto('/workbench');
  await openWorkbenchRailIfNeeded(page);
  await selectEmployee(page, p.employeeName);
  await openMemoryDrawer(page);

  const empty = page.getByTestId('employee-memory-empty');
  await expect(empty, 'A 首次打开抽屉应为空态').toBeVisible({ timeout: 15_000 });
  await expect(empty, '空态应说明「只有你能看见这些记忆」').toContainText(ONLY_MINE_TEXT);
  await expect(empty).toContainText(EMPTY_TEXT);
  await expect(page.getByTestId('employee-memory-total'), 'A 空态 total=0')
    .toContainText('共 0 条');
  ev.pageTexts.empty = (await page.getByTestId('employee-memory-drawer').innerText()).slice(0, 800);
  const aListBefore = await memoryApiList(request, p.aToken, p.employeeId);
  expect(aListBefore.total, 'D2 API 回读 A 记忆 total=0').toBe(0);
  ev.apiAssertions.beforeCreate = { total: aListBefore.total, rows: aListBefore.data };
  await shot(page, ev, '1-drawer-empty');
  log(ev, 'D2 done: A 抽屉空态可见（只有你能看见这些记忆）');

  // ── D3 A 新增：UI 填写（中文+特殊字符）+ 敏感级 internal → 提交 ─────────────
  const contentInput = page.getByTestId('employee-memory-content');
  await contentInput.fill(MEMORY_CONTENT);
  const sensitivity = page.getByTestId('employee-memory-sensitivity');
  await expect(sensitivity, '敏感级默认应为内部').toContainText(SENSITIVITY_INTERNAL);
  await sensitivity.click();
  const internalOption = page.locator('.ant-select-dropdown:visible .ant-select-item-option')
    .filter({ hasText: SENSITIVITY_INTERNAL }).first();
  if (await internalOption.count()) {
    await internalOption.click();
    // 选中后收起下拉，避免它悬在列表上影响后续截图与点击。
    if (await page.locator('.ant-select-dropdown:visible').count()) {
      await page.keyboard.press('Escape');
    }
  }
  await expect(sensitivity).toContainText(SENSITIVITY_INTERNAL);

  let createdMemory: MemoryDto | null = null;
  // ── UI-SUBMIT-D3-BEGIN ──
  createdMemory = await submitMemoryForm(page, p, ev);
  // ── UI-SUBMIT-D3-END ──

  // 反假绿核心断言：只有 UI 提交成功后重拉，抽屉才可能出现这条内容。
  const firstItem = page.getByTestId('employee-memory-item').first();
  await expect(firstItem, 'D3 抽屉列表应出现刚记住的内容（反假绿锚点）')
    .toBeVisible({ timeout: 15_000 });
  await expect(firstItem).toContainText('R345 记忆验收');
  await expect(page.getByTestId('employee-memory-total'), 'D3 total 应为 1（反假绿锚点）')
    .toContainText('共 1 条');
  await expect(page.locator('.ant-message-notice').filter({ hasText: ADDED_TOAST }).first(),
    '新增成功 toast 应为「已记住」').toBeVisible({ timeout: 15_000 });
  await expect(contentInput, '提交成功后表单应清空').toHaveValue('');
  expect(createdMemory?.id, '创建响应应带 memory id').toBeTruthy();
  ev.memoryId = createdMemory!.id;
  ev.pageTexts.afterCreate = (await page.getByTestId('employee-memory-drawer').innerText())
    .slice(0, 1200);

  const memoryRows = await dbMemoryRows(p.employeeId);
  expect(memoryRows.length, 'D3 真 DB 应恰好 1 行记忆').toBe(1);
  expect(Number(memoryRows[0].ownerUserId), 'D3 真 DB owner 应为 A').toBe(p.userIds[0]);
  expect(memoryRows[0].scope, 'D3 真 DB scope=private').toBe('private');
  expect(memoryRows[0].content, 'D3 真 DB 内容逐字一致').toBe(MEMORY_CONTENT);
  expect(memoryRows[0].sensitivity, 'D3 真 DB 敏感级 internal').toBe('internal');
  expect(memoryRows[0].id, 'D3 真 DB 行 id 与创建响应一致').toBe(createdMemory!.id);
  ev.dbAssertions.afterCreate = memoryRows;

  const createAudits = await dbAuditRows(p.employeeId, 'employee.memory.create');
  expect(createAudits.length, 'D3 真审计 employee.memory.create 应 1 行').toBe(1);
  const createDetail = createAudits[0].detail ?? {};
  expect(createDetail.employeeId, 'create 审计 detail.employeeId').toBe(p.employeeId);
  expect(createDetail.memoryId, 'create 审计 detail.memoryId').toBe(createdMemory!.id);
  expect(createDetail.sensitivity, 'create 审计 detail.sensitivity').toBe('internal');
  expect(createDetail.contentLength, 'create 审计 detail.contentLength')
    .toBe(MEMORY_CONTENT.length);
  expect(JSON.stringify(createDetail), 'create 审计 detail 不得含正文').not.toContain(SEARCH_HIT);
  expect(createDetail).not.toHaveProperty('content');
  expect(createDetail).not.toHaveProperty('ownerUserId');
  ev.dbAssertions.createAudit = createAudits;
  log(ev, `D3 done: memory=${createdMemory!.id}, DB owner=${p.userIds[0]}`);

  // ── D4 A 搜索：非命中 → 空搜索态；命中 → 只剩命中行；清除 → 恢复 ───────────
  const searchInput = page.getByTestId('employee-memory-search');
  await searchInput.fill(SEARCH_MISS);
  await searchInput.press('Enter');
  const emptySearch = page.getByTestId('employee-memory-empty-search');
  await expect(emptySearch, '非命中关键词应显示搜索空态').toBeVisible({ timeout: 15_000 });
  await expect(emptySearch).toContainText(EMPTY_SEARCH_TEXT);
  await expect(emptySearch).toContainText(ONLY_MINE_TEXT);
  await expect(page.getByTestId('employee-memory-total')).toContainText('共 0 条');

  await searchInput.fill(SEARCH_HIT);
  await searchInput.press('Enter');
  await expect(page.getByTestId('employee-memory-item').first(), '搜索命中应只剩 1 行')
    .toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('employee-memory-item')).toHaveCount(1);
  await expect(page.getByTestId('employee-memory-item').first()).toContainText(SEARCH_HIT);
  await expect(page.getByTestId('employee-memory-total'), '命中搜索 total=1')
    .toContainText('共 1 条');
  const searchApi = await memoryApiList(request, p.aToken, p.employeeId, SEARCH_HIT);
  expect(searchApi.total, 'API 命中搜索 total=1').toBe(1);
  expect(searchApi.data[0]?.content).toBe(MEMORY_CONTENT);
  ev.apiAssertions.search = { q: SEARCH_HIT, total: searchApi.total, rows: searchApi.data };
  // 等 D3 的成功 toast 自然消失，D4 截图只承载搜索态。
  await page.locator('.ant-message-notice').filter({ hasText: ADDED_TOAST }).first()
    .waitFor({ state: 'hidden', timeout: 8_000 }).catch(() => undefined);
  await shot(page, ev, '2-search-hit');

  const clearBtn = page.getByTestId('employee-memory-clear');
  if (await clearBtn.count()) {
    await clearBtn.first().click();
  } else {
    await page.getByRole('button', { name: '清除', exact: true }).click();
  }
  await expect(page.getByTestId('employee-memory-item').first(), '清除搜索后应恢复列表')
    .toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('employee-memory-total')).toContainText('共 1 条');
  await expect(searchInput).toHaveValue('');
  ev.pageTexts.afterSearch = (await page.getByTestId('employee-memory-drawer').innerText())
    .slice(0, 1200);
  log(ev, 'D4 done: miss→空搜索态, hit→1 行, clear→恢复');

  // ── D5 A 删除：UI 二次确认 → toast/空态 + 真 DB 行删除 + 真审计 ────────────
  await page.getByTestId('employee-memory-delete').first().click();
  const confirmModal = page.locator('.ant-modal-confirm:visible')
    .filter({ hasText: DELETE_CONFIRM_TITLE }).first();
  await expect(confirmModal, '删除应弹二次确认').toBeVisible({ timeout: 15_000 });
  await expect(confirmModal).toContainText('删除后将无法恢复');
  const deleteResponse = page.waitForResponse(
    (r) => r.url().includes(`/api/memories/${createdMemory!.id}`)
      && r.request().method() === 'DELETE',
    { timeout: 30_000 },
  );
  await confirmModal.getByRole('button', { name: /删\s*除/ }).click();
  const respDelete = await deleteResponse;
  expect(respDelete.status(), `UI 删除应 200：${await respDelete.text().catch(() => '')}`)
    .toBe(200);
  const deleteBody = await unwrap<{ id: string; deleted: boolean }>(respDelete);
  expect(deleteBody.id, '删除响应 id').toBe(createdMemory!.id);
  expect(deleteBody.deleted, '删除响应 deleted=true').toBe(true);
  ev.apiAssertions.delete = { status: respDelete.status(), body: deleteBody };

  await expect(page.locator('.ant-message-notice').filter({ hasText: DELETED_TOAST }).first(),
    '删除成功 toast 应为「已删除」').toBeVisible({ timeout: 15_000 });
  const emptyAfterDelete = page.getByTestId('employee-memory-empty');
  await expect(emptyAfterDelete, '删除后应回到空态').toBeVisible({ timeout: 15_000 });
  await expect(emptyAfterDelete).toContainText(EMPTY_TEXT);
  await expect(page.getByTestId('employee-memory-total')).toContainText('共 0 条');
  // 等二次确认弹窗关闭动画结束再截图，否则会拍到仍盖在空态上的确认框。
  await expect(confirmModal).toBeHidden({ timeout: 10_000 });
  ev.pageTexts.afterDelete = (await page.getByTestId('employee-memory-drawer').innerText())
    .slice(0, 800);
  await shot(page, ev, '3-deleted');
  log(ev, 'D5a done: UI 删除成功 toast/空态');

  const rowsAfterDelete = await dbMemoryRows(p.employeeId);
  expect(rowsAfterDelete.length, 'D5 真 DB 记忆行应删除').toBe(0);
  ev.dbAssertions.afterDelete = rowsAfterDelete;

  const deleteAudits = await dbAuditRows(p.employeeId, 'employee.memory.delete');
  expect(deleteAudits.length, 'D5 真审计 employee.memory.delete 应 1 行').toBe(1);
  const deleteDetail = deleteAudits[0].detail ?? {};
  expect(deleteDetail.employeeId, 'delete 审计 detail.employeeId').toBe(p.employeeId);
  expect(deleteDetail.memoryId, 'delete 审计 detail.memoryId').toBe(createdMemory!.id);
  expect(deleteDetail.sensitivity, 'delete 审计 detail.sensitivity').toBe('internal');
  expect(JSON.stringify(deleteDetail), 'delete 审计 detail 不得含正文').not.toContain(SEARCH_HIT);
  expect(JSON.stringify(deleteDetail), 'delete 审计 detail 不得含完整正文')
    .not.toContain('R345 记忆验收');
  expect(deleteDetail).not.toHaveProperty('content');
  expect(deleteDetail).not.toHaveProperty('ownerUserId');
  expect(Number(deleteAudits[0].userId), 'delete 审计 actor 应为 A').toBe(p.userIds[0]);
  expect(deleteAudits[0].username, 'delete 审计 username 应为 A').toBe(p.usernames[0]);
  ev.dbAssertions.deleteAudit = deleteAudits;
  const aListAfter = await memoryApiList(request, p.aToken, p.employeeId);
  expect(aListAfter.total, 'D5 API 回读 A 记忆 total=0').toBe(0);
  ev.apiAssertions.afterDelete = { total: aListAfter.total, rows: aListAfter.data };
  log(ev, 'D5 done: DB 0 行、audit 1 行 detail 无正文');

  // ── D6 B 零可见：新 browser context 登录 B → 同员工抽屉空态 ────────────────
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
    await expect(emptyB, 'B 打开同一员工抽屉应为空态').toBeVisible({ timeout: 15_000 });
    await expect(emptyB).toContainText(ONLY_MINE_TEXT);
    await expect(pageB.getByTestId('employee-memory-total'), 'B total=0')
      .toContainText('共 0 条');
    ev.pageTexts.bEmpty = (await pageB.getByTestId('employee-memory-drawer').innerText())
      .slice(0, 800);
    const bList = await memoryApiList(request, p.bToken, p.employeeId);
    expect(bList.total, 'D6 API 回读 B 记忆 total=0').toBe(0);
    expect(bList.data.length, 'D6 API 回读 B 记忆 0 行').toBe(0);
    ev.apiAssertions.bZeroVisible = { total: bList.total, rows: bList.data };
    const bRows = await dbQuery<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "memory"
        WHERE "employee_id" = $1 AND "owner_user_id" = $2`,
      [p.employeeId, p.userIds[1]],
    );
    expect(bRows[0]?.n, 'D6 真 DB 无 B 的记忆行').toBe(0);
    const allRows = await dbMemoryRows(p.employeeId);
    expect(allRows.length, 'D6 真 DB 该员工记忆 0 行（A 已删、B 未建）').toBe(0);
    expect(allRows.find((r) => r.id === createdMemory!.id), 'A 已删行不得复现').toBeUndefined();
    ev.dbAssertions.afterBView = { bCount: bRows[0]?.n ?? -1, allRows };
    log(ev, 'D6 done: B 抽屉空态，API/DB 均 0 行');
    expect(pageBErrors, pageBErrors.join('\n')).toEqual([]);
  } finally {
    await contextB.close().catch(() => undefined);
  }

  // ── 证据收尾 ─────────────────────────────────────────────────────────────
  ev.gaps.push(
    '本旅程未启动执行器/LLM：只证明用户可查看/搜索/新增/删除自己的私人记忆与真 PG/'
    + '真审计副作用，不证明下一轮 LLM 真的读到记忆（R288/R290 已证上下文注入）。'
    + '业务用户为真 API 前置创建（§5.1 账号导入不在本程）；A/B 登录、工作台选员工、'
    + '抽屉查看/新增/搜索/删除均走真 UI。',
  );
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
