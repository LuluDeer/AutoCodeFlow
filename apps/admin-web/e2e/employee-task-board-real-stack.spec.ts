/**
 * 工作事实看板 v1 · 真栈浏览器 L4 旅程（切片 D）。
 * Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis；不启动 LLM/执行器。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium。手工执行：
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *   cd apps/admin-api && npm run build          # dist 需含 task-board 读/写面
 *   cd apps/admin-api && npm run migration:run  # 迁移 226 CreateEmployeeTaskBoard
 *   export ACF_ADMIN_USERNAME='acf-taskboard-admin-...'
 *   export ACF_ADMIN_PASSWORD='<一次性临时 ADMIN 口令>'
 *   node artifacts/verification/employee-task-board-v1/browser/temp-admin.mjs create
 *   cd apps/admin-web && npx playwright test \
 *     -c scripts/playwright.employee-task-board.config.ts
 *   node artifacts/verification/employee-task-board-v1/browser/temp-admin.mjs delete
 *
 * ## 旅程（契约 docs/plan/employee-task-board-v1.md §2.4）
 *   D1 真 API 前置：能力 → 员工 → 草稿版本 → 发布 → 业务用户 A + active grant；
 *      API + 真 PG 回读（employee/version/user/grant，task_board 基线 0 行，
 *      迁移 226 已应用记录）。
 *   D2 A 真 UI 登录 → /workbench「我的员工」→ 选中员工 → 打开记忆抽屉 →
 *      「工作事实」Tab → 空态「还没有工作事实」。
 *   D3 A UI 新建 `customer/C-001` state（含中文/特殊字符）→ 201 version=1、
 *      列表出现 v1、total=1；真 DB 1 行 updated_by_user_id=A；真审计 create 1 行
 *      且 detail 不含 state 明文；截图。
 *   D4 A UI 点行编辑 → JSON 修改 → 保存带 expectedVersion=1 → version=2、
 *      列表 v2；真 DB version=2、state 更新；真审计 update 1 行；截图。
 *   D5 并发冲突：打开编辑（v2）→ 外部客户端 PUT expectedVersion=2 → v3；
 *      UI 用旧 expectedVersion=2 保存 → 409 TASK_BOARD_VERSION_CONFLICT，
 *      弹窗不关闭、显示 v3/currentState、TextArea 刷新为最新内容、不覆盖；
 *      DB 仍为 v3 external；截图。
 *   双视口 desktop/narrow 各跑一遍；每视口截图 ≤3（合计 ≤6）+ evidence JSON。
 *
 * ## 反假绿（契约 §4）
 *   把 D5 的「弹窗内保存（带 expectedVersion）」临时改成 API 直提交且不带
 *   expectedVersion 的覆盖（见 `UI-SAVE-CONFLICT` 标记块），「409 冲突」断言
 *   必须转红；`cp` 逐字还原、sha256 一致后复跑双视口必须全绿。产物见
 *   browser/anti-false-green.json。
 *
 * ## 边界
 *   不启动执行器/LLM：本旅程只证明有 grant 的用户可从真 UI 维护工作事实、
 *   乐观锁冲突可见且不覆盖，以及真 PG/审计副作用；不证明 agent/MCP 自动写
 *   task_board（契约 §5 非目标）。员工/用户/版本/授权为真 API 前置创建（账号
 *   导入不在本程）；A 的登录、工作台选员工、抽屉「工作事实」Tab、新建/编辑/
 *   冲突均走真 UI。
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect, test, type Page, type APIRequestContext, type APIResponse,
} from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3123';
// 本机 dev 库 admin 口令与 .env 历史不一致：口令由进程 env 注入，临时 ADMIN 由
// run 脚本（browser/temp-admin.mjs）在库外一次性创建/删除，不写进仓库。
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD
  ?? process.env.E2E_INITIAL_ADMIN_PASSWORD
  ?? 'admin123';
// D1 业务用户口令：创建时写入，A 真 UI 登录使用同一口令。
const USER_PASS = process.env.ACF_TASKBOARD_USER_PASSWORD ?? 'TaskBoard2@123456';

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(E2E_DIR, '..', '..', '..');
const API_DIR = join(REPO_ROOT, 'apps', 'admin-api');
const SHOT_DIR = join(
  REPO_ROOT, 'artifacts', 'verification', 'employee-task-board-v1', 'browser',
);
const RUN_TAG = process.env.ACF_TASKBOARD_RUN_TAG ??
  `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

// ── 真 UI 文案（workbench.zh.ts 的 workbench.taskBoard.*）────────────────────
const TAB_TEXT = '工作事实';
const EMPTY_TEXT = '还没有工作事实';
const CREATED_TOAST = '已创建工作事实';
const SAVED_TOAST = '已保存';
const CONFLICT_TITLE = '保存冲突';

const ENTITY_TYPE = 'customer';
const ENTITY_ID = 'C-001';
const STATE_V1 = {
  name: '远舟',
  tier: 'A',
  note: 'R358 工作事实验收 & <加急> 100%',
};
const STATE_V2 = {
  name: '远舟',
  tier: 'A+',
  note: 'R358 工作事实验收：编辑后（中文 & 特殊字符 <ok>）',
};
const STATE_V3_EXTERNAL = {
  name: '远舟',
  tier: 'A+',
  note: 'R358 外部客户端并发更新（应保留）',
};
const STATE_UI_STALE = {
  name: '远舟',
  tier: 'A+',
  note: 'R358 UI 旧版本保存（不得覆盖）',
};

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
interface DbTaskBoardRow {
  id: string;
  employeeId: string;
  entityType: string;
  entityId: string;
  state: Record<string, unknown>;
  version: number;
  updatedByUserId: number | null;
  updatedByThread: string | null;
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

async function dbTaskBoardRows(employeeId: string): Promise<DbTaskBoardRow[]> {
  return dbQuery<DbTaskBoardRow>(
    `SELECT "id", "employee_id" AS "employeeId", "entity_type" AS "entityType",
            "entity_id" AS "entityId", "state", "version",
            "updated_by_user_id" AS "updatedByUserId",
            "updated_by_thread" AS "updatedByThread",
            "created_at" AS "createdAt", "updated_at" AS "updatedAt"
       FROM "employee_task_board"
      WHERE "employee_id" = $1
      ORDER BY "updated_at" ASC, "id" ASC`,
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
async function dbMigration226(): Promise<{ name: string; timestamp: string } | null> {
  const rows = await dbQuery<{ name: string; timestamp: string }>(
    `SELECT "name", "timestamp"::text AS "timestamp"
       FROM "migrations"
      WHERE "timestamp" = 1790000000226 OR "name" LIKE '%TaskBoard%'
      ORDER BY "id" DESC LIMIT 1`,
  );
  return rows[0] ?? null;
}
async function dbProvisionSnapshot(employeeId: string, versionId: string, userId: number) {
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
    `SELECT "id", "username", "role", "isActive" FROM "users" WHERE "id" = $1`,
    [userId],
  ))[0] ?? null;
  const grants = await dbQuery<DbGrantRow>(
    `SELECT "id", "user_id" AS "userId", "status" FROM "employee_grant"
      WHERE "employee_id" = $1 AND "user_id" = $2
      ORDER BY "granted_at" ASC`,
    [employeeId, userId],
  );
  const taskBoardCount = ((await dbQuery<{ n: number }>(
    `SELECT count(*)::int AS "n" FROM "employee_task_board" WHERE "employee_id" = $1`,
    [employeeId],
  ))[0]?.n) ?? -1;
  return { employee, version, user, grants, taskBoardCount };
}

// ── 证据 ────────────────────────────────────────────────────────────────────
interface TaskBoardItemDto {
  id: string;
  employeeId: string;
  entityType: string;
  entityId: string;
  state: Record<string, unknown>;
  version: number;
  updatedByUserId: number | null;
  updatedByThread: string | null;
  createdAt: string;
  updatedAt: string;
}
interface TaskBoardPageDto {
  data: TaskBoardItemDto[];
  total: number;
  page: number;
  pageSize: number;
}
interface Evidence {
  startedAt: string;
  finishedAt?: string;
  durationSeconds?: number;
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
  entity: { entityType: string; entityId: string };
  states: Record<string, unknown>;
  migration226: { name: string; timestamp: string } | null;
  pageTexts: Record<string, string>;
  gaps: string[];
  screenshots: string[];
  pageErrors: string[];
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[task-board-v1] ${msg}`);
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
async function openTaskBoardTab(page: Page) {
  const tab = page.getByTestId('employee-memory-tab-task-board');
  await expect(tab, '记忆抽屉应有「工作事实」Tab').toBeVisible({ timeout: 15_000 });
  await expect(tab).toContainText(TAB_TEXT);
  await tab.click();
  await expect(page.getByTestId('employee-task-board-panel'), '「工作事实」面板应渲染')
    .toBeVisible({ timeout: 20_000 });
}
async function taskBoardList(
  request: APIRequestContext, token: string, employeeId: string,
): Promise<TaskBoardPageDto> {
  const resp = await request.get(
    `${API_BASE}/api/employee-desk/${employeeId}/task-board?page=1&pageSize=20`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  expect(resp.status(), `list task board: ${await resp.text().catch(() => '')}`).toBe(200);
  return unwrap<TaskBoardPageDto>(resp);
}
async function taskBoardGet(
  request: APIRequestContext, token: string, employeeId: string,
): Promise<TaskBoardItemDto> {
  const resp = await request.get(
    `${API_BASE}/api/employee-desk/${employeeId}/task-board/${ENTITY_TYPE}/${ENTITY_ID}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  expect(resp.status(), `get task board: ${await resp.text().catch(() => '')}`).toBe(200);
  return unwrap<TaskBoardItemDto>(resp);
}
async function taskBoardPut(
  request: APIRequestContext, token: string, employeeId: string,
  data: { state: Record<string, unknown>; expectedVersion?: number },
): Promise<APIResponse> {
  return request.put(
    `${API_BASE}/api/employee-desk/${employeeId}/task-board/${ENTITY_TYPE}/${ENTITY_ID}`,
    { headers: { Authorization: `Bearer ${token}` }, data },
  );
}
function parseJsonOrThrow(value: string, label: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    expect(parsed && typeof parsed === 'object' && !Array.isArray(parsed), `${label} 应为 JSON 对象`)
      .toBe(true);
    return parsed as Record<string, unknown>;
  } catch (error) {
    throw new Error(`${label} 不是合法 JSON：${String(error)}`, { cause: error });
  }
}

// ── 反假绿变异锚点：正常路径绝不调用这个函数 ─────────────────────────────────
/** 变异体：绕过弹窗保存，直接 PUT 覆盖且不带 expectedVersion。 */
export async function apiSaveWithoutExpectedVersion(
  request: APIRequestContext, p: Provisioned, ev: Evidence,
): Promise<APIResponse> {
  const resp = await request.put(
    `${API_BASE}/api/employee-desk/${p.employeeId}/task-board/${ENTITY_TYPE}/${ENTITY_ID}`,
    {
      headers: { Authorization: `Bearer ${p.aToken}` },
      data: { state: STATE_UI_STALE },
    },
  );
  ev.apiAssertions.antiFalseGreenMutant = {
    status: resp.status(),
    body: await resp.text().catch(() => ''),
  };
  log(ev, `ANTI-FALSE-GREEN MUTANT: D5 直提交 PUT 且不带 expectedVersion（status=${resp.status()}）`);
  return resp;
}

/** D5 正常路径：弹窗内点保存（带 expectedVersion），返回 409 响应。 */
async function saveTaskBoardEditFromDialog(
  page: Page, p: Provisioned, ev: Evidence,
): Promise<APIResponse> {
  const putResponse = page.waitForResponse(
    (r) => r.url().includes(`/api/employee-desk/${p.employeeId}/task-board/${ENTITY_TYPE}/${ENTITY_ID}`)
      && r.request().method() === 'PUT',
    { timeout: 30_000 },
  );
  await page.getByTestId('employee-task-board-edit-save').click();
  const resp = await putResponse;
  ev.apiAssertions.conflictRequest = {
    status: resp.status(),
    request: JSON.parse(resp.request().postData() ?? '{}') as unknown,
  };
  return resp;
}

interface Provisioned {
  employeeId: string;
  employeeName: string;
  versionId: string;
  capabilityKey: string;
  username: string;
  userId: number;
  adminToken: string;
  aToken: string;
}

/** D1：真 API 前置（能力 → 员工 → 草稿版本 → 发布 → 1 用户 + active grant）。 */
async function provisionAsAdmin(
  request: APIRequestContext, ev: Evidence, suffix: string,
): Promise<Provisioned> {
  const admin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
  const hdr = { Authorization: `Bearer ${admin.accessToken}` };
  const label = slug(ev.project);
  const prefix = `taskboard-${label}-${suffix}`;
  const employeeName = `${prefix}-emp`;
  const username = `${prefix}-u1`;
  const capabilityKey = `taskboard.${label}.${suffix}`;

  // 1) 能力：发布版本的能力集非空且 key 真实存在。
  const capResp = await request.post(`${API_BASE}/api/capabilities`, {
    headers: hdr,
    data: {
      key: capabilityKey,
      kind: 'skill',
      label: '工作事实看板验收只读能力',
      visibility: 'global',
      manifest: { name: capabilityKey, description: 'R358 真栈验收能力' },
    },
  });
  expect(capResp.status(), `create capability: ${await capResp.text().catch(() => '')}`)
    .toBe(201);

  // 2) 员工。
  const empResp = await request.post(`${API_BASE}/api/employees`, {
    headers: hdr,
    data: { name: employeeName, title: '工作事实看板验收工位' },
  });
  expect(empResp.status(), `create employee: ${await empResp.text().catch(() => '')}`).toBe(201);
  const employee = await unwrap<{ id: string }>(empResp);
  log(ev, `employee ready: ${employee.id}`);

  // 3) 草稿版本 + 发布（工作台员工列表要求 employee published 且 currentVersion published）。
  const draftResp = await request.post(`${API_BASE}/api/employees/${employee.id}/versions`, {
    headers: hdr,
    data: {
      personaPrompt: '[r358] 你是工作事实看板验收员工，只做只读能力演示。',
      capabilitySet: [capabilityKey],
      changelog: 'R358 工作事实看板真栈验收初版',
    },
  });
  expect(draftResp.status(), `create draft: ${await draftResp.text().catch(() => '')}`).toBe(201);
  const draft = await unwrap<{ id: string }>(draftResp);
  const pubResp = await request.post(
    `${API_BASE}/api/employees/${employee.id}/versions/${draft.id}/publish`,
    { headers: hdr, data: { changelog: 'R358 工作事实看板真栈验收发布' } },
  );
  expect(pubResp.status(), `publish: ${await pubResp.text().catch(() => '')}`).toBe(201);
  const published = await unwrap<{ id: string; status: string }>(pubResp);
  expect(published.status).toBe('published');
  log(ev, `version published: ${published.id}`);

  // 4) 1 个业务用户（已知测试口令，A 真 UI 登录）。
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

  // 5) active grant（同员工；capabilitySubset 空 = 不额外收窄）。
  const grantResp = await request.post(`${API_BASE}/api/employees/${employee.id}/grants`, {
    headers: hdr,
    data: { principalKind: 'user', userId: user.id, capabilitySubset: [] },
  });
  expect(grantResp.status(), `create grant user=${user.id}: ${await grantResp.text().catch(() => '')}`)
    .toBe(201);
  const grant = await unwrap<{ id: string; status: string }>(grantResp);
  expect(grant.status).toBe('active');
  log(ev, `grant ready: ${grant.id} active`);

  const aLogin = await apiLogin(request, username, USER_PASS);
  return {
    employeeId: employee.id,
    employeeName,
    versionId: published.id,
    capabilityKey,
    username,
    userId: user.id,
    adminToken: admin.accessToken,
    aToken: aLogin.accessToken,
  };
}

test('工作事实看板 v1 真栈 L4：新建→编辑 version 增→UI 冲突不覆盖', async (
  { page, request }, testInfo,
) => {
  const startedMs = Date.now();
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
    entity: { entityType: ENTITY_TYPE, entityId: ENTITY_ID },
    states: { v1: STATE_V1, v2: STATE_V2, v3External: STATE_V3_EXTERNAL, uiStale: STATE_UI_STALE },
    migration226: null,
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

  // ── D1 前置：真 API 就位 + 真 PG 回读 + 迁移 226 应用记录 ─────────────────
  const p = await provisionAsAdmin(request, ev, ev.runTag);
  ev.employeeId = p.employeeId;
  ev.employeeName = p.employeeName;
  ev.versionId = p.versionId;
  ev.capabilityKey = p.capabilityKey;
  ev.username = p.username;
  ev.userId = p.userId;

  const migration = await dbMigration226();
  expect(migration, '迁移 226 CreateEmployeeTaskBoard 应已应用（migrations 有记录）')
    .not.toBeNull();
  ev.migration226 = migration;

  const provisionDb = await dbProvisionSnapshot(p.employeeId, p.versionId, p.userId);
  expect(provisionDb.employee?.status, '真 PG 员工应为 published').toBe('published');
  expect(provisionDb.employee?.currentVersionId, '真 PG 员工应指向已发布版本')
    .toBe(p.versionId);
  expect(provisionDb.version?.status, '真 PG 版本应为 published').toBe('published');
  expect(provisionDb.version?.capabilitySet, '真 PG 版本能力集应含验收能力')
    .toContain(p.capabilityKey);
  expect(provisionDb.user?.username, '真 PG 应有业务用户 A').toBe(p.username);
  expect(provisionDb.user?.role, '业务用户角色 user').toBe('user');
  expect(provisionDb.user?.isActive, '业务用户 active').toBe(true);
  expect(provisionDb.grants.map((g) => Number(g.userId)), '真 PG 应有 A 的授权')
    .toEqual([p.userId]);
  expect(provisionDb.grants.every((g) => g.status === 'active'), 'D1 授权均 active').toBe(true);
  expect(provisionDb.taskBoardCount, 'D1 起点工作事实基线应为 0 行').toBe(0);
  ev.dbAssertions.afterProvision = provisionDb;

  const listBefore = await taskBoardList(request, p.aToken, p.employeeId);
  expect(listBefore.total, 'D1 API 回读工作事实 total=0').toBe(0);
  ev.apiAssertions.beforeCreate = { total: listBefore.total, rows: listBefore.data };
  log(ev, `D1 ready: employee=${p.employeeId}, user=${p.userId}, migration=${migration.name}`);

  // ── D2 A 真 UI：登录 → 我的员工 → 选中 → 记忆抽屉「工作事实」Tab ──────────
  await browserLogin(page, p.username, USER_PASS);
  await page.goto('/workbench');
  await openWorkbenchRailIfNeeded(page);
  await selectEmployee(page, p.employeeName);
  await openMemoryDrawer(page);
  await openTaskBoardTab(page);

  const empty = page.getByTestId('employee-task-board-empty');
  await expect(empty, 'A 首次打开「工作事实」应为空态').toBeVisible({ timeout: 15_000 });
  await expect(empty).toContainText(EMPTY_TEXT);
  await expect(page.getByTestId('employee-task-board-total'), 'A 空态 total=0')
    .toContainText('共 0 条');
  ev.pageTexts.empty = (await page.getByTestId('employee-task-board-panel').innerText())
    .slice(0, 800);
  log(ev, 'D2 done: 「工作事实」Tab 空态可见');

  // ── D3 A 新建 customer/C-001：UI 填写 + 提交 → 列表 v1 ────────────────────
  await page.getByTestId('employee-task-board-create').click();
  const createForm = page.getByTestId('employee-task-board-create-form');
  await expect(createForm, '新建表单应出现').toBeVisible({ timeout: 15_000 });
  await page.getByTestId('employee-task-board-create-entity-type').fill(ENTITY_TYPE);
  await page.getByTestId('employee-task-board-create-entity-id').fill(ENTITY_ID);
  await page.getByTestId('employee-task-board-create-state').fill(JSON.stringify(STATE_V1, null, 2));

  const createResponsePromise = page.waitForResponse(
    (r) => r.url().includes(`/api/employee-desk/${p.employeeId}/task-board/${ENTITY_TYPE}/${ENTITY_ID}`)
      && r.request().method() === 'PUT',
    { timeout: 30_000 },
  );
  await page.getByTestId('employee-task-board-create-submit').click();
  const createResp = await createResponsePromise;
  expect(createResp.status(), `UI 创建工作事实应 201：${await createResp.text().catch(() => '')}`)
    .toBe(201);
  const created = await unwrap<TaskBoardItemDto>(createResp);
  expect(created.version, '创建响应 version=1').toBe(1);
  expect(created.entityType, '创建响应 entityType').toBe(ENTITY_TYPE);
  expect(created.entityId, '创建响应 entityId').toBe(ENTITY_ID);
  expect(created.state, '创建响应 state 与 UI 输入一致').toEqual(STATE_V1);
  const createPosted = JSON.parse(createResp.request().postData() ?? '{}') as {
    state?: Record<string, unknown>; expectedVersion?: unknown;
  };
  expect(createPosted.state, '创建 PUT 载荷 state 与 UI 输入一致').toEqual(STATE_V1);
  expect(createPosted).not.toHaveProperty('expectedVersion');
  ev.apiAssertions.create = {
    status: createResp.status(),
    request: createPosted,
    response: created,
  };

  const row = page.locator(
    `[data-testid="employee-task-board-row"][data-entity-type="${ENTITY_TYPE}"][data-entity-id="${ENTITY_ID}"]`,
  ).first();
  await expect(row, 'D3 列表应出现 customer/C-001（反假绿锚点）').toBeVisible({ timeout: 15_000 });
  await expect(row.getByTestId('employee-task-board-row-entity-type')).toHaveText(ENTITY_TYPE);
  await expect(row.getByTestId('employee-task-board-row-entity-id')).toHaveText(ENTITY_ID);
  await expect(row.getByTestId('employee-task-board-row-version'), 'D3 列表应显示 v1')
    .toHaveText('v1');
  await expect(page.getByTestId('employee-task-board-total'), 'D3 total=1')
    .toContainText('共 1 条');
  await expect(page.locator('.ant-message-notice').filter({ hasText: CREATED_TOAST }).first(),
    '创建成功 toast 应为「已创建工作事实」').toBeVisible({ timeout: 15_000 });
  await expect(createForm, '创建成功后表单应收起').toBeHidden({ timeout: 10_000 });
  ev.pageTexts.afterCreate = (await page.getByTestId('employee-task-board-panel').innerText())
    .slice(0, 1200);

  const dbRowsAfterCreate = await dbTaskBoardRows(p.employeeId);
  expect(dbRowsAfterCreate.length, 'D3 真 DB 应恰好 1 行工作事实').toBe(1);
  expect(dbRowsAfterCreate[0].employeeId, 'D3 DB employee_id').toBe(p.employeeId);
  expect(dbRowsAfterCreate[0].entityType, 'D3 DB entity_type').toBe(ENTITY_TYPE);
  expect(dbRowsAfterCreate[0].entityId, 'D3 DB entity_id').toBe(ENTITY_ID);
  expect(dbRowsAfterCreate[0].state, 'D3 DB state 与 UI 输入一致').toEqual(STATE_V1);
  expect(Number(dbRowsAfterCreate[0].version), 'D3 DB version=1').toBe(1);
  expect(Number(dbRowsAfterCreate[0].updatedByUserId), 'D3 DB updated_by_user_id=A')
    .toBe(p.userId);
  expect(dbRowsAfterCreate[0].updatedByThread, 'D3 DB updated_by_thread 为空').toBeNull();
  ev.dbAssertions.afterCreate = dbRowsAfterCreate;

  const createAudits = await dbAuditRows(p.employeeId, 'employee.task_board.create');
  expect(createAudits.length, 'D3 真审计 employee.task_board.create 应 1 行').toBe(1);
  const createDetail = createAudits[0].detail ?? {};
  expect(createDetail.employeeId, 'create 审计 detail.employeeId').toBe(p.employeeId);
  expect(createDetail.entityType, 'create 审计 detail.entityType').toBe(ENTITY_TYPE);
  expect(createDetail.entityId, 'create 审计 detail.entityId').toBe(ENTITY_ID);
  expect(Number(createDetail.version), 'create 审计 detail.version=1').toBe(1);
  expect(createDetail).not.toHaveProperty('state');
  expect(JSON.stringify(createDetail), 'create 审计 detail 不得含 state 明文').not.toContain('远舟');
  ev.dbAssertions.createAudit = createAudits;
  await shot(page, ev, '1-created-v1');
  log(ev, `D3 done: row=${created.id}, DB version=1`);

  // ── D4 A 编辑：点行 → 改 JSON → 保存带 expectedVersion=1 → v2 ──────────────
  await row.click();
  const editDialog = page.getByTestId('employee-task-board-edit-dialog');
  await expect(editDialog, 'D4 点击行应打开编辑弹窗').toBeVisible({ timeout: 15_000 });
  await expect(editDialog).toContainText('编辑工作事实');
  await expect(page.getByTestId('employee-task-board-edit-entity-type')).toHaveText(ENTITY_TYPE);
  await expect(page.getByTestId('employee-task-board-edit-entity-id')).toHaveText(ENTITY_ID);
  await expect(page.getByTestId('employee-task-board-edit-version'), 'D4 弹窗当前版本 v1')
    .toContainText('v1');
  // 点行可能先 GET 单条再回填：等到 TextArea 真出现 v1 内容再解析，避免读到 {} 初值。
  await expect(page.getByTestId('employee-task-board-edit-state'), 'D4 弹窗应回填当前 state')
    .toHaveValue(/远舟/, { timeout: 10_000 });
  const stateBeforeEdit = parseJsonOrThrow(
    await page.getByTestId('employee-task-board-edit-state').inputValue(),
    'D4 弹窗预填 state',
  );
  expect(stateBeforeEdit, 'D4 弹窗预填 state 应等于 v1').toEqual(STATE_V1);

  await page.getByTestId('employee-task-board-edit-state').fill(JSON.stringify(STATE_V2, null, 2));
  const editResponsePromise = page.waitForResponse(
    (r) => r.url().includes(`/api/employee-desk/${p.employeeId}/task-board/${ENTITY_TYPE}/${ENTITY_ID}`)
      && r.request().method() === 'PUT',
    { timeout: 30_000 },
  );
  await page.getByTestId('employee-task-board-edit-save').click();
  const editResp = await editResponsePromise;
  expect(editResp.status(), `UI 编辑保存应 200：${await editResp.text().catch(() => '')}`)
    .toBe(200);
  const edited = await unwrap<TaskBoardItemDto>(editResp);
  expect(edited.version, '编辑响应 version=2').toBe(2);
  expect(edited.state, '编辑响应 state 与 UI 输入一致').toEqual(STATE_V2);
  const editPosted = JSON.parse(editResp.request().postData() ?? '{}') as {
    state?: Record<string, unknown>; expectedVersion?: unknown;
  };
  expect(editPosted.state, '编辑 PUT 载荷 state 与 UI 输入一致').toEqual(STATE_V2);
  expect(editPosted.expectedVersion, '编辑 PUT 必须带 expectedVersion=1 数字')
    .toBe(1);
  ev.apiAssertions.edit = {
    status: editResp.status(),
    request: editPosted,
    response: edited,
  };

  await expect(page.locator('.ant-message-notice').filter({ hasText: SAVED_TOAST }).first(),
    '编辑成功 toast 应为「已保存」').toBeVisible({ timeout: 15_000 });
  await expect(editDialog, '保存成功后弹窗应关闭').toBeHidden({ timeout: 15_000 });
  await expect(row.getByTestId('employee-task-board-row-version'), 'D4 列表应显示 v2')
    .toHaveText('v2');
  ev.pageTexts.afterEdit = (await page.getByTestId('employee-task-board-panel').innerText())
    .slice(0, 1200);

  const dbRowsAfterEdit = await dbTaskBoardRows(p.employeeId);
  expect(dbRowsAfterEdit.length, 'D4 真 DB 仍应 1 行').toBe(1);
  expect(Number(dbRowsAfterEdit[0].version), 'D4 真 DB version=2').toBe(2);
  expect(dbRowsAfterEdit[0].state, 'D4 真 DB state 已更新').toEqual(STATE_V2);
  expect(Number(dbRowsAfterEdit[0].updatedByUserId), 'D4 DB updated_by_user_id=A')
    .toBe(p.userId);
  ev.dbAssertions.afterEdit = dbRowsAfterEdit;

  const editAudits = await dbAuditRows(p.employeeId, 'employee.task_board.update');
  expect(editAudits.length, 'D4 真审计 employee.task_board.update 应 1 行').toBe(1);
  const editDetail = editAudits[0].detail ?? {};
  expect(Number(editDetail.version), 'update 审计 detail.version=2').toBe(2);
  expect(editDetail).not.toHaveProperty('state');
  expect(JSON.stringify(editDetail), 'update 审计 detail 不得含 state 明文').not.toContain('远舟');
  ev.dbAssertions.editAudit = editAudits;

  const apiAfterEdit = await taskBoardGet(request, p.aToken, p.employeeId);
  expect(apiAfterEdit.version, 'D4 API 单条回读 version=2').toBe(2);
  expect(apiAfterEdit.state, 'D4 API 单条回读 state').toEqual(STATE_V2);
  ev.apiAssertions.afterEdit = apiAfterEdit;
  await shot(page, ev, '2-edited-v2');
  log(ev, `D4 done: version 1→2, DB state updated`);

  // 等成功 toast 自然消失，避免遮挡后续弹窗截图。
  await page.locator('.ant-message-notice').filter({ hasText: SAVED_TOAST }).first()
    .waitFor({ state: 'hidden', timeout: 8_000 }).catch(() => undefined);

  // ── D5 并发冲突：外部 v3，UI 用旧 v2 保存 → 409 不覆盖 ─────────────────────
  await row.click();
  await expect(editDialog, 'D5 再次打开编辑弹窗').toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('employee-task-board-edit-version'), 'D5 弹窗当前版本 v2')
    .toContainText('v2');
  await expect(page.getByTestId('employee-task-board-edit-state'), 'D5 弹窗应回填 v2 state')
    .toHaveValue(/编辑后/, { timeout: 10_000 });
  const stateBeforeConflict = parseJsonOrThrow(
    await page.getByTestId('employee-task-board-edit-state').inputValue(),
    'D5 弹窗预填 state',
  );
  expect(stateBeforeConflict, 'D5 弹窗预填 state 应等于 v2').toEqual(STATE_V2);

  // 外部客户端（另一浏览器/脚本）先更新到 v3。
  const externalResp = await taskBoardPut(request, p.aToken, p.employeeId, {
    state: STATE_V3_EXTERNAL,
    expectedVersion: 2,
  });
  expect([200, 201], `外部更新应成功：${await externalResp.text().catch(() => '')}`)
    .toContain(externalResp.status());
  const externalBody = await unwrap<TaskBoardItemDto>(externalResp);
  expect(externalBody.version, '外部更新 version=3').toBe(3);
  expect(externalBody.state, '外部更新 state').toEqual(STATE_V3_EXTERNAL);
  ev.apiAssertions.externalUpdate = { status: externalResp.status(), body: externalBody };

  const dbAfterExternal = await dbTaskBoardRows(p.employeeId);
  expect(Number(dbAfterExternal[0]?.version), 'D5 外部更新后 DB version=3').toBe(3);
  expect(dbAfterExternal[0]?.state, 'D5 外部更新后 DB state').toEqual(STATE_V3_EXTERNAL);

  // UI 仍拿着 v2 的旧 expectedVersion 保存 → 409。
  await page.getByTestId('employee-task-board-edit-state').fill(JSON.stringify(STATE_UI_STALE, null, 2));
  // ── UI-SAVE-CONFLICT-BEGIN ──
  const conflictResponse = await saveTaskBoardEditFromDialog(page, p, ev);
  // ── UI-SAVE-CONFLICT-END ──
  expect(conflictResponse.status(), 'D5 冲突保存应 409（反假绿锚点）').toBe(409);

  // 先断言用户可见冲突（反假绿主锚点），再核对错误体细节。
  const conflictAlert = page.getByTestId('employee-task-board-conflict');
  await expect(conflictAlert, 'D5 409 后应显示冲突 Alert（反假绿锚点）')
    .toBeVisible({ timeout: 15_000 });
  await expect(conflictAlert).toContainText(CONFLICT_TITLE);
  await expect(page.getByTestId('employee-task-board-conflict-version'),
    'D5 冲突 Alert 应展示 currentVersion v3').toHaveText('v3');
  await expect(page.getByTestId('employee-task-board-conflict-state'))
    .toContainText('外部客户端并发更新');
  await expect(page.getByTestId('employee-task-board-edit-version'), 'D5 弹窗版本应刷新为 v3')
    .toContainText('v3');
  await expect(page.getByTestId('employee-task-board-edit-state'),
    'D5 TextArea 应刷新为服务端 currentState').toHaveValue(/外部客户端并发更新/, { timeout: 10_000 });

  const conflictErr = await conflictResponse.json().catch(() => ({})) as {
    errorCode?: string; params?: { currentVersion?: number; currentState?: unknown };
  };
  expect(conflictErr.errorCode, 'D5 错误码应为 TASK_BOARD_VERSION_CONFLICT')
    .toBe('TASK_BOARD_VERSION_CONFLICT');
  expect(Number(conflictErr.params?.currentVersion), 'D5 409 params.currentVersion=3').toBe(3);
  expect(conflictErr.params?.currentState, 'D5 409 params.currentState 为外部 v3')
    .toEqual(STATE_V3_EXTERNAL);

  const refreshedState = parseJsonOrThrow(
    await page.getByTestId('employee-task-board-edit-state').inputValue(),
    'D5 conflict 后 TextArea',
  );
  expect(refreshedState, 'D5 TextArea 应刷新为服务端 currentState，而非 UI 旧值')
    .toEqual(STATE_V3_EXTERNAL);
  await expect(editDialog, 'D5 冲突后弹窗不得关闭').toBeVisible();

  const dbAfterConflict = await dbTaskBoardRows(p.employeeId);
  expect(Number(dbAfterConflict[0]?.version), 'D5 冲突后 DB 版本仍为 v3（未被旧值覆盖）').toBe(3);
  expect(dbAfterConflict[0]?.state, 'D5 冲突后 DB state 仍为外部 v3').toEqual(STATE_V3_EXTERNAL);
  ev.dbAssertions.afterConflict = dbAfterConflict;

  const updateAuditsAfterConflict = await dbAuditRows(p.employeeId, 'employee.task_board.update');
  expect(updateAuditsAfterConflict.length,
    'D5 冲突保存不得写 update 审计（含外部更新共 2 行）').toBe(2);
  ev.dbAssertions.updateAuditsAfterConflict = updateAuditsAfterConflict;
  ev.pageTexts.conflict = (await page.getByTestId('employee-task-board-panel').innerText())
    .slice(0, 1600);
  await shot(page, ev, '3-conflict-v3');
  log(ev, 'D5 done: 409 conflict visible, TextArea refreshed to v3, DB not overwritten');

  // 关闭弹窗（Esc），避免动画残留影响页面错误收尾。
  await page.keyboard.press('Escape');
  await expect(editDialog).toBeHidden({ timeout: 10_000 }).catch(() => undefined);

  // ── 证据收尾 ─────────────────────────────────────────────────────────────
  ev.gaps.push(
    '本旅程未启动执行器/LLM：只证明有 active grant 的用户可从真 UI 新建/编辑/看到乐观锁冲突，'
    + '以及真 PG/真审计副作用，不证明 agent/MCP 自动写 task_board 或 LLM 读取（契约 §5 非目标）。'
    + '员工/用户/版本/授权为真 API 前置创建；A 的登录、工作台选员工、记忆抽屉「工作事实」Tab、'
    + '新建/编辑/冲突保存均走真 UI。',
  );
  ev.pageErrors = pageErrors.map((e) => String(e));
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
  expect(ev.screenshots.length, '每视口截图 ≤3（双视口合计 ≤6）').toBeLessThanOrEqual(3);
  ev.finishedAt = new Date().toISOString();
  ev.durationSeconds = Math.round((Date.now() - startedMs) / 100) / 10;
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(
    join(SHOT_DIR, `evidence-${slug(testInfo.project.name)}.json`),
    JSON.stringify(ev, null, 2),
  );
});
