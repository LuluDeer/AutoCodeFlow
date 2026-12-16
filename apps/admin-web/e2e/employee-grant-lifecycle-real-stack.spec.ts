/**
 * 数字员工授权生命周期 v1 · 真栈浏览器 L4 旅程（切片 D）。
 * Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis；不启动 LLM/执行器。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium。手工执行：
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *   cd apps/admin-api && npm run build          # 旧 dist 没有 batch-revoke / expired 读面
 *   cd apps/admin-api && npm run migration:run  # 迁移 221：expired 状态 + revoked_at CHECK
 *   export ACF_ADMIN_USERNAME='acf-lifecycle-admin-...'
 *   export ACF_ADMIN_PASSWORD='<一次性临时 ADMIN 口令>'
 *   cd apps/admin-web && npx playwright test \
 *     -c scripts/playwright.employee-grant-lifecycle.config.ts
 *
 * ## 旅程（契约 docs/plan/employee-grant-lifecycle-v1.md §2.4）
 *   D1 真 API 前置：能力 → 员工 → 草稿版本 → 发布 → 2 个业务用户；user1 一条
 *      `expiryAt` 已过去的 grant（API 接受历史时间），user2 一条 active grant；
 *      API + 真 PG 回读两行（DB 里 user1 仍是 active，读面按有效期算 expired）。
 *   D2 ADMIN 真 UI 登录 → 员工详情 → user1 行显示「已过期」（非「生效中」）、
 *      用户名可见、该行无「调整配额 / 撤销」按钮；截图。
 *   D3 真 UI「批量授权」勾选 user1 → 提交 ⇒ toast「新建 1，跳过 0」；API + 真 PG
 *      回读 user1 两行（旧 expired / 新 active），user1 active 0→1，全员工 active 1→2。
 *   D5a user1 真 token `POST /api/employee-desk/:id/sessions` ⇒ 201（重发有效）。
 *   D4 真 UI「批量撤销」勾选 user1+user2 两条 active → 填原因 → 提交 ⇒ toast
 *      「撤销 2，跳过 0」；真 PG active 0 行、两条 active 行 revoked；同批重提 ⇒
 *      toast「撤销 0，跳过 2」且行数不变。
 *   D5b user1 再发一次 desk session ⇒ 403 `EMPLOYEE_GRANT_MISSING`（撤销真的收回访问）。
 *   双视口 desktop/narrow 各跑一遍；每视口截图 ≤3（合计 ≤6）+ evidence JSON。
 *
 * ## 反假绿（契约 §4）
 *   把 D3/D4 的「弹窗内 UI checkbox 勾选」临时改成 API 直提交（见
 *   `UI-SELECT-D3/D4` 标记块），「弹窗内已选 N 条」断言必须转红；`cp` 逐字还原、
 *   sha256 一致后复跑必须全绿。产物见 browser/anti-false-green.json。
 *
 * ## 边界
 *   本程只到授权写面与 desk 闸门；用户创建/登录走真 API 前置（§5.1 账号导入不在
 *   本程），ADMIN 登录、员工详情、两个弹窗的勾选与提交均走真 UI。不启动执行器/LLM，
 *   因此 desk session 只证明「闸门放行/拒绝」与会话/线程落库，不证明模型回复。
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect, test, type Page, type Locator, type Response, type APIRequestContext,
} from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3112';
// ADMIN 口令按既有真栈套件口径由进程 env 注入（本机 dev 库 seed 值与当前 .env
// 占位可能不同）；不把口令写进仓库。临时 ADMIN 用户由 run 脚本一次性建/删。
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD
  ?? process.env.E2E_INITIAL_ADMIN_PASSWORD
  ?? 'admin123';
// D5 业务用户口令：D1 创建用户时写入，登录同一口令。
const LIFECYCLE_USER_PASS = process.env.ACF_LIFECYCLE_USER_PASSWORD ?? 'Lifecycle2@123456';

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(E2E_DIR, '..', '..', '..');
const API_DIR = join(REPO_ROOT, 'apps', 'admin-api');
const SHOT_DIR = join(
  REPO_ROOT, 'artifacts', 'verification', 'employee-grant-lifecycle-v1', 'browser',
);
const RUN_TAG = process.env.ACF_GRANT_LIFECYCLE_RUN_TAG ??
  `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

// ── 真 UI 文案（employeeDetail.zh.ts，页面以 autoflow-lang=zh 注入）────────────
const GRANTS_SECTION = '授权管理';
const STATUS_EXPIRED = '已过期';
const STATUS_ACTIVE = '生效中';
const ADJUST_QUOTA = '调整配额';
const REVOKE_ONE = '撤销';
const BATCH_GRANT_TRIGGER = '批量授权';
const BATCH_GRANT_TITLE = '批量发放员工授权';
const BATCH_GRANT_OK = '确认发放';
const BATCH_GRANT_SEARCH = '按用户名 / 姓名搜索用户';
// 批量撤销弹窗（切片 B 的 empDetail.grants.batchRevoke.*；以下为契约 B-5 词条口径）
const BATCH_REVOKE_TRIGGER = '批量撤销';
const BATCH_REVOKE_TITLE = '批量撤销员工授权';
const BATCH_REVOKE_OK = '确认撤销';
const BATCH_REVOKE_REASON_LABEL = '撤销原因';
const BATCH_REVOKE_REASON = 'R344 真栈验收：项目结束，收回访问';
const BATCH_REVOKE_EMPTY = '没有可撤销的授权';

/** 反假绿锚点：只有 UI checkbox 真的勾了 N 人，弹窗才会显示这一行。
 *  批量授权弹窗词条是「已选 N / 200 名用户」，批量撤销弹窗是「已选 N 条」。 */
const selectedGrantRe = (n: number) =>
  new RegExp(`已选\\s*${n}\\s*\\/\\s*200\\s*名用户`);
const confirmGrantRe = (n: number) => new RegExp(`将向\\s*${n}\\s*名用户发放`);
const selectedRevokeRe = (n: number) => new RegExp(`已选\\s*${n}\\s*条`);
const confirmRevokeRe = (n: number) => new RegExp(`将撤销\\s*${n}\\s*条`);
const doneGrantRe = (created: number, skipped: number) =>
  new RegExp(`新建\\s*${created}\\s*条[，,].*跳过\\s*${skipped}\\s*条`);
const doneRevokeRe = (revoked: number, skipped: number) =>
  new RegExp(`撤销\\s*${revoked}\\s*条[，,].*跳过\\s*${skipped}\\s*条`);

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

interface DbGrantRow {
  id: string;
  user_id: number;
  status: string;
  expiry_at: Date | string | null;
  revoked_at: Date | string | null;
}
async function dbGrantRows(employeeId: string): Promise<DbGrantRow[]> {
  const client = new PgClient(DB_CONFIG);
  await client.connect();
  try {
    const result = await client.query(
      `SELECT id, user_id, status, expiry_at, revoked_at
         FROM employee_grant
        WHERE employee_id = $1
        ORDER BY granted_at ASC, id ASC`,
      [employeeId],
    );
    return result.rows as unknown as DbGrantRow[];
  } finally {
    await client.end().catch(() => undefined);
  }
}
async function dbActiveCount(employeeId: string): Promise<number> {
  const rows = await dbGrantRows(employeeId);
  return rows.filter((row) => row.status === 'active').length;
}

// ── 证据 ────────────────────────────────────────────────────────────────────
interface BatchResp {
  created: number;
  skipped: number;
  createdGrantIds: string[];
  skippedUserIds: number[];
}
interface BatchRevokeResp {
  revoked: number;
  skipped: number;
  revokedGrantIds: string[];
  skippedUserIds: number[];
}
interface GrantRow {
  id: string;
  userId: number | string;
  username?: string | null;
  email?: string | null;
  status: string;
  expiryAt?: string | null;
  revokedAt?: string | null;
  capabilitySubset?: string[];
  grantedBy?: string | null;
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
  userIds: number[];
  usernames: string[];
  grantsBefore: number;
  grantsAfterRegrant: number;
  grantsAfterRevoke: number;
  grantsAfterResubmit: number;
  pageTexts: Record<string, string>;
  gaps: string[];
  screenshots: string[];
  pageErrors: string[];
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[grant-lifecycle-v1] ${msg}`);
}
function slug(project: string): string {
  return project.includes('narrow') ? 'narrow' : 'desktop';
}
async function unwrap<T = unknown>(resp: Response): Promise<T> {
  const body = await resp.json().catch(() => ({}));
  return (body?.data ?? body) as T;
}
function listRows(raw: unknown): unknown[] {
  const outer = (raw && typeof raw === 'object' && 'data' in raw
    ? (raw as { data?: unknown }).data
    : raw) as unknown;
  const inner = outer && typeof outer === 'object' && 'data' in outer
    ? (outer as { data?: unknown }).data
    : outer;
  const rows = Array.isArray(inner)
    ? inner
    : (outer as { items?: unknown[]; list?: unknown[] })?.items
      ?? (outer as { list?: unknown[] })?.list;
  return Array.isArray(rows) ? rows : [];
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
async function grantRows(
  request: APIRequestContext, employeeId: string, token: string,
): Promise<GrantRow[]> {
  const resp = await request.get(`${API_BASE}/api/employees/${employeeId}/grants`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(resp.status(), `list grants: ${await resp.text().catch(() => '')}`).toBe(200);
  return listRows(await resp.json()) as GrantRow[];
}
function activeForUser(rows: GrantRow[], userId: number): GrantRow[] {
  return rows.filter((row) => row.status === 'active' && Number(row.userId) === userId);
}
function rowsForUser(rows: GrantRow[], userId: number): GrantRow[] {
  return rows.filter((row) => Number(row.userId) === userId);
}
function sorted(ids: number[]): number[] {
  return [...ids].sort((a, b) => a - b);
}

/** 授权行定位：桌面 = 表格行，narrow = 移动卡（useIsMobile ≤768px）。 */
function grantEntry(page: Page, username: string): Locator {
  return page
    .locator('.ant-table-tbody tr.ant-table-row, .ant-card.ant-card-small')
    .filter({ hasText: username });
}
function batchGrantModal(page: Page): Locator {
  return page.locator('.ant-modal:visible').filter({ hasText: BATCH_GRANT_TITLE }).first();
}
function batchRevokeModal(page: Page): Locator {
  return page.locator('.ant-modal:visible').filter({ hasText: BATCH_REVOKE_TITLE }).first();
}
/** 真 UI 勾选：搜索后逐个点 antd checkbox，并在勾选后校验 checked 状态。 */
async function selectUsersInModal(
  page: Page, modal: Locator, query: string, usernames: string[], ev: Evidence,
) {
  const search = modal.getByPlaceholder(BATCH_GRANT_SEARCH);
  await search.fill(query);
  const rows = modal.locator('.ant-table-tbody tr.ant-table-row');
  await expect(rows, `搜索 ${query} 应恰好框出 ${usernames.length} 名用户`)
    .toHaveCount(usernames.length, { timeout: 15_000 });
  for (const username of usernames) {
    const row = rows.filter({ hasText: username });
    await expect(row, `候选行 ${username} 应唯一`).toHaveCount(1);
    const checkbox = row.locator('input[type="checkbox"]');
    const visual = row.locator('.ant-checkbox-inner').first();
    if (await visual.count()) {
      await visual.click();
    } else {
      await checkbox.check();
    }
    await expect(checkbox, `${username} 勾选后应为 checked`).toBeChecked();
    log(ev, `UI checkbox selected: ${username}`);
  }
}
/** 批量撤销弹窗只列 active 行：按 username 勾选（无搜索框）。 */
async function selectGrantRowsInModal(
  page: Page, modal: Locator, usernames: string[], ev: Evidence,
) {
  const rows = modal.locator('.ant-table-tbody tr.ant-table-row');
  await expect(rows, `批量撤销弹窗应列出 ${usernames.length} 条 active 授权`)
    .toHaveCount(usernames.length, { timeout: 15_000 });
  for (const username of usernames) {
    const row = rows.filter({ hasText: username });
    await expect(row, `可撤销行 ${username} 应唯一`).toHaveCount(1);
    const checkbox = row.locator('input[type="checkbox"]');
    const visual = row.locator('.ant-checkbox-inner').first();
    if (await visual.count()) {
      await visual.click();
    } else {
      await checkbox.check();
    }
    await expect(checkbox, `${username} 勾选后应为 checked`).toBeChecked();
    log(ev, `UI checkbox selected for revoke: ${username}`);
  }
}

// ── 反假绿变异锚点：正常路径绝不调用下面两个函数 ─────────────────────────────
export async function apiBatchCreateDirect(
  request: APIRequestContext,
  p: { employeeId: string; userIds: number[]; adminToken: string },
  ev: Evidence,
) {
  const resp = await request.post(`${API_BASE}/api/employees/${p.employeeId}/grants/batch`, {
    headers: { Authorization: `Bearer ${p.adminToken}` },
    data: { userIds: [p.userIds[0]] },
  });
  expect(resp.status(), `mutant batch create: ${await resp.text().catch(() => '')}`).toBe(201);
  log(ev, 'ANTI-FALSE-GREEN MUTANT: D3 直提交 API，绕过弹窗 checkbox');
}
export async function apiBatchRevokeDirect(
  request: APIRequestContext,
  p: { employeeId: string; userIds: number[]; adminToken: string },
  ev: Evidence,
) {
  const resp = await request.post(
    `${API_BASE}/api/employees/${p.employeeId}/grants/batch-revoke`,
    {
      headers: { Authorization: `Bearer ${p.adminToken}` },
      data: { userIds: p.userIds, reason: 'anti-false-green mutant' },
    },
  );
  expect([200, 201], `mutant batch revoke: ${await resp.text().catch(() => '')}`)
    .toContain(resp.status());
  log(ev, 'ANTI-FALSE-GREEN MUTANT: D4 直提交 API，绕过弹窗 checkbox');
}

interface Provisioned {
  employeeId: string;
  employeeName: string;
  versionId: string;
  capabilityKey: string;
  usernames: string[];
  userIds: number[];
  userQuery: string;
  adminToken: string;
  expiredGrantId: string;
  user2GrantId: string;
}

/** D1：真 API 前置（能力 → 员工 → 草稿版本 → 发布 → 2 用户 → 1 expired + 1 active grant）。 */
async function provisionAsAdmin(
  request: APIRequestContext, ev: Evidence, suffix: string,
): Promise<Provisioned> {
  const admin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
  const hdr = { Authorization: `Bearer ${admin.accessToken}` };
  const label = slug(ev.project);
  const userQuery = `glife-${label}-${suffix}`;
  const employeeName = `${userQuery}-emp`;
  const usernames = [`${userQuery}-u1`, `${userQuery}-u2`];
  const capabilityKey = `glife.${label}.${suffix}`;

  // 1) 能力：D5 要求发布版本的能力集非空且 key 真实存在。
  const capResp = await request.post(`${API_BASE}/api/capabilities`, {
    headers: hdr,
    data: {
      key: capabilityKey,
      kind: 'skill',
      label: '生命周期验收只读能力',
      visibility: 'global',
      manifest: { name: capabilityKey, description: 'R344 真栈验收能力' },
    },
  });
  expect(capResp.status(), `create capability: ${await capResp.text().catch(() => '')}`)
    .toBe(201);

  // 2) 员工。
  const empResp = await request.post(`${API_BASE}/api/employees`, {
    headers: hdr,
    data: { name: employeeName, title: '授权生命周期验收工位' },
  });
  expect(empResp.status(), `create employee: ${await empResp.text().catch(() => '')}`).toBe(201);
  const employee = await unwrap<{ id: string }>(empResp);
  log(ev, `employee ready: ${employee.id}`);

  // 3) 草稿版本 + 发布（desk 闸门要求员工 published 且 currentVersion published）。
  const draftResp = await request.post(`${API_BASE}/api/employees/${employee.id}/versions`, {
    headers: hdr,
    data: {
      personaPrompt: '[r344] 你是授权生命周期验收员工，只做只读能力演示。',
      capabilitySet: [capabilityKey],
      changelog: 'R344 生命周期真栈验收初版',
    },
  });
  expect(draftResp.status(), `create draft: ${await draftResp.text().catch(() => '')}`).toBe(201);
  const draft = await unwrap<{ id: string }>(draftResp);
  const pubResp = await request.post(
    `${API_BASE}/api/employees/${employee.id}/versions/${draft.id}/publish`,
    { headers: hdr, data: { changelog: 'R344 生命周期真栈验收发布' } },
  );
  expect(pubResp.status(), `publish: ${await pubResp.text().catch(() => '')}`).toBe(201);
  const published = await unwrap<{ id: string; status: string }>(pubResp);
  expect(published.status).toBe('published');
  log(ev, `version published: ${published.id}`);

  // 4) 2 个业务用户（已知测试口令，D5 用其登录）。
  const userIds: number[] = [];
  for (const username of usernames) {
    const r = await request.post(`${API_BASE}/api/users`, {
      headers: hdr,
      data: {
        username,
        email: `${username}@autoflow.local`,
        password: LIFECYCLE_USER_PASS,
        role: 'user',
      },
    });
    expect(r.status(), `create user ${username}: ${await r.text().catch(() => '')}`).toBe(201);
    const user = await unwrap<{ id: number }>(r);
    userIds.push(user.id);
    log(ev, `user ready: ${username} (id=${user.id})`);
  }

  // 5) user1：历史 expiryAt（API 接受过去时间）；user2：active 无过期。
  const expiredResp = await request.post(`${API_BASE}/api/employees/${employee.id}/grants`, {
    headers: hdr,
    data: {
      principalKind: 'user',
      userId: userIds[0],
      capabilitySubset: [],
      expiryAt: '2020-01-01T00:00:00.000Z',
    },
  });
  expect(expiredResp.status(), `create expired grant: ${await expiredResp.text().catch(() => '')}`)
    .toBe(201);
  const expiredGrant = await unwrap<{ id: string; status: string }>(expiredResp);
  expect(expiredGrant.status, '读面应把历史 expiryAt 算成 expired').toBe('expired');

  const activeResp = await request.post(`${API_BASE}/api/employees/${employee.id}/grants`, {
    headers: hdr,
    data: { principalKind: 'user', userId: userIds[1], capabilitySubset: [] },
  });
  expect(activeResp.status(), `create active grant: ${await activeResp.text().catch(() => '')}`)
    .toBe(201);
  const activeGrant = await unwrap<{ id: string; status: string }>(activeResp);
  expect(activeGrant.status).toBe('active');

  const rows = await grantRows(request, employee.id, admin.accessToken);
  expect(rows.length, 'D1 起点应恰好 2 行 grant').toBe(2);
  const dbRows = await dbGrantRows(employee.id);
  expect(dbRows.length, '真 PG 应恰好 2 行 grant').toBe(2);
  // DB 里 user1 仍是 active（懒失效尚未触发），读面必须已经说 expired。
  const dbExpired = dbRows.find((row) => row.id === expiredGrant.id);
  expect(dbExpired?.status, 'D1 时 DB 旧行仍为 active（尚未懒失效）').toBe('active');

  return {
    employeeId: employee.id,
    employeeName,
    versionId: published.id,
    capabilityKey,
    usernames,
    userIds,
    userQuery,
    adminToken: admin.accessToken,
    expiredGrantId: expiredGrant.id,
    user2GrantId: activeGrant.id,
  };
}

test('授权生命周期 v1 真栈 L4：过期可见 → UI 重发 → UI 批量撤销 → 失权', async (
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
    employeeId: '',
    employeeName: '',
    versionId: '',
    userIds: [],
    usernames: [],
    grantsBefore: -1,
    grantsAfterRegrant: -1,
    grantsAfterRevoke: -1,
    grantsAfterResubmit: -1,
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
  ev.userIds = p.userIds;
  ev.usernames = p.usernames;
  ev.grantsBefore = (await grantRows(request, p.employeeId, p.adminToken)).length;
  ev.apiAssertions.provision = {
    employeeId: p.employeeId,
    employeeName: p.employeeName,
    versionId: p.versionId,
    capabilityKey: p.capabilityKey,
    usernames: p.usernames,
    userIds: p.userIds,
    expiredGrantId: p.expiredGrantId,
    user2GrantId: p.user2GrantId,
    grantsBefore: ev.grantsBefore,
  };
  ev.dbAssertions.afterProvision = await dbGrantRows(p.employeeId);
  log(ev, `D1 ready: grantsBefore=${ev.grantsBefore}`);

  // ── D2 ADMIN 真 UI 登录 → 员工详情 → 过期可见且无操作入口 ──────────────────
  await browserLogin(page, ADMIN_USER, ADMIN_PASS);
  await page.goto(`/employees/${p.employeeId}`);
  await expect(page.getByText(GRANTS_SECTION, { exact: false }).first())
    .toBeVisible({ timeout: 20_000 });
  const expiredEntry = grantEntry(page, p.usernames[0]);
  await expect(expiredEntry, '授权表应有 user1 行且用户名可见')
    .toHaveCount(1, { timeout: 20_000 });
  await expect(expiredEntry, 'user1 行应显示「已过期」').toContainText(STATUS_EXPIRED);
  await expect(expiredEntry, 'user1 行不得显示「生效中」').not.toContainText(STATUS_ACTIVE);
  await expect(expiredEntry.getByRole('button', { name: ADJUST_QUOTA }),
    '过期行不得露出「调整配额」').toHaveCount(0);
  await expect(expiredEntry.getByRole('button', { name: REVOKE_ONE }),
    '过期行不得露出「撤销」').toHaveCount(0);
  const activeEntry = grantEntry(page, p.usernames[1]);
  await expect(activeEntry, 'user2 行应显示「生效中」').toContainText(STATUS_ACTIVE);
  ev.pageTexts.expiredEntry = (await expiredEntry.innerText()).slice(0, 500);
  ev.pageTexts.activeEntry = (await activeEntry.innerText()).slice(0, 500);
  await shot(page, ev, '1-expired-row');
  log(ev, 'D2 done: expired tag visible, username visible, no row actions');

  // ── D3 真 UI「批量授权」勾选 user1 → 提交 ⇒ 新建 1 跳过 0 ─────────────────
  const grantTrigger = page.getByRole('button', { name: BATCH_GRANT_TRIGGER });
  await expect(grantTrigger, '员工详情应有「批量授权」入口').toBeVisible({ timeout: 20_000 });
  await grantTrigger.click();
  const grantModal = batchGrantModal(page);
  await expect(grantModal, '批量授权弹窗应打开').toBeVisible({ timeout: 15_000 });
  await expect(grantModal).toContainText(BATCH_GRANT_TITLE);

  // ── UI-SELECT-D3-BEGIN ──
  await selectUsersInModal(page, grantModal, p.usernames[0], [p.usernames[0]], ev);
  // ── UI-SELECT-D3-END ──

  // 反假绿核心断言：UI 勾选必须真的发生。API 直提交会让这条转红。
  await expect(grantModal.getByText(selectedGrantRe(1)).first(),
    '弹窗内已选 1 条（反假绿锚点）').toBeVisible({ timeout: 10_000 });
  await expect(grantModal.getByText(confirmGrantRe(1)).first(),
    '确认文案应写明向 1 名用户发放').toBeVisible({ timeout: 10_000 });
  ev.pageTexts.regrantSelected = await grantModal.getByText(selectedGrantRe(1)).first().innerText();
  ev.pageTexts.regrantConfirm = await grantModal.getByText(confirmGrantRe(1)).first().innerText();

  const postGrant = page.waitForResponse(
    (r) => r.url().includes(`/api/employees/${p.employeeId}/grants/batch`)
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await grantModal.getByRole('button', { name: BATCH_GRANT_OK }).click();
  const respGrant = await postGrant;
  expect(respGrant.status(), `批量重发应 201：${await respGrant.text().catch(() => '')}`).toBe(201);
  const bodyGrant = await unwrap<BatchResp>(respGrant);
  expect(bodyGrant.created, '重发应新建 1 条').toBe(1);
  expect(bodyGrant.skipped, '重发应跳过 0 条').toBe(0);
  expect(sorted(bodyGrant.skippedUserIds ?? []), '重发无跳过用户').toEqual([]);
  const postedGrant = JSON.parse(respGrant.request().postData() ?? '{}') as { userIds?: number[] };
  expect(sorted(postedGrant.userIds ?? []), 'POST 载荷 userIds 必须等于 UI 勾选的 user1')
    .toEqual([p.userIds[0]]);
  ev.apiAssertions.regrant = {
    status: respGrant.status(), body: bodyGrant, requestUserIds: postedGrant.userIds,
  };

  await expect(page.locator('.ant-message-notice').filter({ hasText: doneGrantRe(1, 0) }).first(),
    'UI 成功提示应为新建 1 条、跳过 0 条').toBeVisible({ timeout: 15_000 });
  ev.pageTexts.regrantToast = await page.locator('.ant-message-notice')
    .filter({ hasText: doneGrantRe(1, 0) }).first().innerText();

  await expect.poll(async () => (await grantRows(request, p.employeeId, p.adminToken)).length,
    { timeout: 20_000 }).toBe(3);
  const afterRegrant = await grantRows(request, p.employeeId, p.adminToken);
  ev.grantsAfterRegrant = afterRegrant.length;
  const user1Rows = rowsForUser(afterRegrant, p.userIds[0]);
  expect(user1Rows.length, 'user1 应有旧 expired + 新 active 两行').toBe(2);
  const oldRow = user1Rows.find((row) => row.id === p.expiredGrantId);
  expect(oldRow?.status, '旧行读面应为 expired').toBe('expired');
  const newActive = user1Rows.find((row) => row.id !== p.expiredGrantId);
  expect(newActive?.status, '新行应为 active').toBe('active');
  expect(newActive?.id, '新行必须是新 id').not.toBe(p.expiredGrantId);
  expect(activeForUser(afterRegrant, p.userIds[0]).length, 'user1 active 0→1').toBe(1);
  expect(afterRegrant.filter((row) => row.status === 'active').length,
    '全员工 active 1→2（user2 原有 1）').toBe(2);
  const dbAfterRegrant = await dbGrantRows(p.employeeId);
  ev.dbAssertions.afterRegrant = dbAfterRegrant;
  const dbOld = dbAfterRegrant.find((row) => row.id === p.expiredGrantId);
  expect(dbOld?.status, '真 PG 旧行应已懒失效为 expired').toBe('expired');
  expect(dbOld?.revoked_at, '真 PG 旧行 revoked_at 应等于 expiry_at').toBeTruthy();
  const dbNew = dbAfterRegrant.find((row) => row.id === newActive?.id);
  expect(dbNew?.status, '真 PG 新行应为 active').toBe('active');
  expect(dbAfterRegrant.filter((row) => row.status === 'active').length,
    '真 PG active 行数应为 2').toBe(2);
  ev.apiAssertions.afterRegrant = {
    rows: afterRegrant.map((row) => ({
      id: row.id, userId: row.userId, username: row.username, status: row.status,
      expiryAt: row.expiryAt, revokedAt: row.revokedAt,
    })),
    user1Active: activeForUser(afterRegrant, p.userIds[0]).length,
    totalActive: afterRegrant.filter((row) => row.status === 'active').length,
  };
  await shot(page, ev, '2-regranted');
  log(ev, `D3 done: grants ${ev.grantsBefore}→${ev.grantsAfterRegrant}, created=1`);

  // ── D5a 重发有效：user1 真 token 发起 desk session ⇒ 201 ────────────────────
  const user1Login = await apiLogin(request, p.usernames[0], LIFECYCLE_USER_PASS);
  const deskBody = { prompt: 'R344 真栈验收：重发后发起一次会话' };
  const sess1 = await request.post(
    `${API_BASE}/api/employee-desk/${p.employeeId}/sessions`,
    { headers: { Authorization: `Bearer ${user1Login.accessToken}` }, data: deskBody },
  );
  expect(sess1.status(), `D5a desk session 应 201：${await sess1.text().catch(() => '')}`)
    .toBe(201);
  const sess1Body = await unwrap<{ sessionId: string; threadId: string }>(sess1);
  expect(sess1Body.sessionId, 'D5a 应返回 sessionId').toBeTruthy();
  expect(sess1Body.threadId, 'D5a 应返回 threadId').toBeTruthy();
  ev.apiAssertions.deskSessionAfterRegrant = {
    status: sess1.status(), sessionId: sess1Body.sessionId, threadId: sess1Body.threadId,
  };
  log(ev, `D5a done: desk session 201 (${sess1Body.sessionId})`);

  // ── D4 真 UI「批量撤销」勾选 user1+user2 → 填原因 → 提交 ───────────────────
  // 面板重拉是异步的：先等 user1 的旧 expired + 新 active 两行都出现在 UI，
  // 否则「批量撤销」弹窗打开时的快照可能只含 user2，勾不满 2 条。
  await expect(
    page.locator('.ant-table-tbody tr.ant-table-row, .ant-card.ant-card-small')
      .filter({ hasText: p.usernames[0] }),
    'D3 后面板应显示 user1 的旧 expired + 新 active 两条授权',
  ).toHaveCount(2, { timeout: 20_000 });
  const revokeTrigger = page.getByRole('button', { name: BATCH_REVOKE_TRIGGER });
  await expect(revokeTrigger, '员工详情应有「批量撤销」入口').toBeVisible({ timeout: 20_000 });
  await revokeTrigger.click();
  const revokeModal = batchRevokeModal(page);
  await expect(revokeModal, '批量撤销弹窗应打开').toBeVisible({ timeout: 15_000 });
  await expect(revokeModal).toContainText(BATCH_REVOKE_TITLE);

  // ── UI-SELECT-D4-BEGIN ──
  await selectGrantRowsInModal(page, revokeModal, p.usernames, ev);
  // ── UI-SELECT-D4-END ──

  // 反假绿核心断言：UI 勾选必须真的发生。API 直提交会让这条转红。
  await expect(revokeModal.getByText(selectedRevokeRe(2)).first(),
    '弹窗内已选 2 条（反假绿锚点）').toBeVisible({ timeout: 10_000 });
  await expect(revokeModal.getByText(confirmRevokeRe(2)).first(),
    '确认文案应写明将撤销 2 条').toBeVisible({ timeout: 10_000 });
  ev.pageTexts.revokeSelected = await revokeModal.getByText(selectedRevokeRe(2)).first().innerText();
  ev.pageTexts.revokeConfirm = await revokeModal.getByText(confirmRevokeRe(2)).first().innerText();
  const reasonInput = revokeModal.getByLabel(BATCH_REVOKE_REASON_LABEL);
  if (await reasonInput.count()) {
    await reasonInput.fill(BATCH_REVOKE_REASON);
  } else {
    await revokeModal.locator('textarea').first().fill(BATCH_REVOKE_REASON);
  }

  const postRevoke = page.waitForResponse(
    (r) => r.url().includes(`/api/employees/${p.employeeId}/grants/batch-revoke`)
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await revokeModal.getByRole('button', { name: BATCH_REVOKE_OK }).click();
  const respRevoke = await postRevoke;
  expect([200, 201], `批量撤销应成功：${await respRevoke.text().catch(() => '')}`)
    .toContain(respRevoke.status());
  const bodyRevoke = await unwrap<BatchRevokeResp>(respRevoke);
  expect(bodyRevoke.revoked, '首次撤销应 2 条').toBe(2);
  expect(bodyRevoke.skipped, '首次撤销应跳过 0 条').toBe(0);
  expect(sorted(bodyRevoke.skippedUserIds ?? []), '首次撤销无跳过用户').toEqual([]);
  expect(bodyRevoke.revokedGrantIds?.length, '应返回 2 个 revoked grant id').toBe(2);
  // 硬断言：修复 TypeORM `[rows,rowCount]` 解包后不得再出现 "undefined" 字符串。
  for (const grantId of bodyRevoke.revokedGrantIds) {
    expect(grantId, 'revokedGrantIds 必须是真实 uuid，不能是 undefined 字符串')
      .not.toBe('undefined');
    expect(grantId, 'revokedGrantIds 必须是真实 uuid').toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  }
  const postedRevoke = JSON.parse(respRevoke.request().postData() ?? '{}') as {
    userIds?: number[]; reason?: string;
  };
  expect(sorted(postedRevoke.userIds ?? []), 'POST 载荷 userIds 必须等于 UI 勾选的 2 人')
    .toEqual(sorted(p.userIds));
  expect(postedRevoke.reason, '原因应随请求提交').toBe(BATCH_REVOKE_REASON);
  ev.apiAssertions.revoke = {
    status: respRevoke.status(), body: bodyRevoke,
    requestUserIds: postedRevoke.userIds, requestReason: postedRevoke.reason,
  };

  await expect(page.locator('.ant-message-notice').filter({ hasText: doneRevokeRe(2, 0) }).first(),
    'UI 成功提示应为撤销 2 条、跳过 0 条').toBeVisible({ timeout: 15_000 });
  ev.pageTexts.revokeToast = await page.locator('.ant-message-notice')
    .filter({ hasText: doneRevokeRe(2, 0) }).first().innerText();

  await expect.poll(async () => dbActiveCount(p.employeeId), { timeout: 20_000 }).toBe(0);
  const afterRevoke = await grantRows(request, p.employeeId, p.adminToken);
  ev.grantsAfterRevoke = afterRevoke.length;
  expect(afterRevoke.filter((row) => row.status === 'active').length,
    'API 回读全员工 active 应为 0').toBe(0);
  const dbAfterRevoke = await dbGrantRows(p.employeeId);
  ev.dbAssertions.afterRevoke = dbAfterRevoke;
  expect(dbAfterRevoke.filter((row) => row.status === 'active').length,
    '真 PG active 应为 0 行').toBe(0);
  for (const grantId of bodyRevoke.revokedGrantIds) {
    const row = dbAfterRevoke.find((item) => item.id === grantId);
    expect(row?.status, `真 PG ${grantId} 应为 revoked`).toBe('revoked');
    expect(row?.revoked_at, `真 PG ${grantId} revoked_at 应非空`).toBeTruthy();
  }
  expect(dbAfterRevoke.find((row) => row.id === p.expiredGrantId)?.status,
    '旧 expired 行不得被批量撤销改写').toBe('expired');
  ev.apiAssertions.afterRevoke = {
    rows: afterRevoke.map((row) => ({
      id: row.id, userId: row.userId, username: row.username, status: row.status,
      revokedAt: row.revokedAt,
    })),
  };
  await shot(page, ev, '3-batch-revoked');
  log(ev, `D4 done: grants=${ev.grantsAfterRevoke}, revoked=2, db active=0`);

  // ── D4b 同批重提：UI（弹窗仍开）优先；否则按 B-2 禁用入口 + API 幂等证明 ──
  const sameBatch = { userIds: p.userIds, reason: BATCH_REVOKE_REASON };
  if (await revokeModal.isVisible().catch(() => false)) {
    const postAgain = page.waitForResponse(
      (r) => r.url().includes(`/api/employees/${p.employeeId}/grants/batch-revoke`)
        && r.request().method() === 'POST',
      { timeout: 30_000 },
    );
    await revokeModal.getByRole('button', { name: BATCH_REVOKE_OK }).click();
    const respAgain = await postAgain;
    expect([200, 201], `同批重提应成功：${await respAgain.text().catch(() => '')}`)
      .toContain(respAgain.status());
    const bodyAgain = await unwrap<BatchRevokeResp>(respAgain);
    expect(bodyAgain.revoked, '同批重提 revoked 必须为 0').toBe(0);
    expect(bodyAgain.skipped, '同批重提 skipped 必须为 2').toBe(2);
    expect(sorted(bodyAgain.skippedUserIds ?? []), '跳过的正是这 2 人')
      .toEqual(sorted(p.userIds));
    ev.apiAssertions.revokeAgain = { status: respAgain.status(), body: bodyAgain };
    await expect(page.locator('.ant-message-notice')
      .filter({ hasText: doneRevokeRe(0, 2) }).first(),
    '同批重提 UI 提示应为撤销 0 条、跳过 2 条').toBeVisible({ timeout: 15_000 });
    ev.pageTexts.revokeAgainToast = await page.locator('.ant-message-notice')
      .filter({ hasText: doneRevokeRe(0, 2) }).first().innerText();
    log(ev, 'D4b done: same batch re-submitted via still-open modal, revoked=0 skipped=2');
  } else {
    // B-2：成功后关弹窗 + 无 active 行时入口禁用 ⇒ 同一弹窗无法二次提交。
    // 契约 D4 仍要求「同批重提」的幂等语义：断言入口确实禁用，再用 API 同载荷
    // 重提证明 revoked=0/skipped=2，并如实记 gap（不冒充 UI toast）。
    await expect(revokeTrigger, '无 active 行时「批量撤销」入口应禁用').toBeDisabled();
    // B-2 的提示挂在 Tooltip 的 span[title] 上（按钮自身无 title）。
    await expect(page.locator(`span[title="${BATCH_REVOKE_EMPTY}"]`).first(),
      '禁用提示应为「没有可撤销的授权」').toHaveCount(1);
    ev.gaps.push(
      'D4b：切片 B 成功后关闭弹窗且无 active 行时禁用入口（B-2），同一 UI 弹窗无法'
      + '二次提交；已断言入口禁用 + 「没有可撤销的授权」提示，同批幂等改用 API 同载荷'
      + '重提证明（revoked=0/skipped=2），未产生 UI toast「撤销 0，跳过 2」。',
    );
    const respAgain = await request.post(
      `${API_BASE}/api/employees/${p.employeeId}/grants/batch-revoke`,
      { headers: { Authorization: `Bearer ${p.adminToken}` }, data: sameBatch },
    );
    expect([200, 201], `同批重提应成功：${await respAgain.text().catch(() => '')}`)
      .toContain(respAgain.status());
    const bodyAgain = await unwrap<BatchRevokeResp>(respAgain);
    expect(bodyAgain.revoked, '同批重提 revoked 必须为 0').toBe(0);
    expect(bodyAgain.skipped, '同批重提 skipped 必须为 2').toBe(2);
    expect(sorted(bodyAgain.skippedUserIds ?? []), '跳过的正是这 2 人')
      .toEqual(sorted(p.userIds));
    ev.apiAssertions.revokeAgain = { status: respAgain.status(), body: bodyAgain, via: 'api' };
    log(ev, 'D4b done: entry disabled; idempotency proven via API re-submit');
  }

  const afterAgain = await grantRows(request, p.employeeId, p.adminToken);
  ev.grantsAfterResubmit = afterAgain.length;
  expect(ev.grantsAfterResubmit, '同批重提后 grant 行数不得变化').toBe(ev.grantsAfterRevoke);
  const dbAfterAgain = await dbGrantRows(p.employeeId);
  expect(dbAfterAgain.length, '真 PG 行数不得变化').toBe(dbAfterRevoke.length);
  expect(dbAfterAgain.filter((row) => row.status === 'active').length,
    '真 PG 仍应为 0 行 active').toBe(0);
  ev.dbAssertions.afterResubmit = dbAfterAgain;

  // ── D5b 失权副作用：user1 再发 desk session ⇒ 403 EMPLOYEE_GRANT_MISSING ────
  const sess2 = await request.post(
    `${API_BASE}/api/employee-desk/${p.employeeId}/sessions`,
    { headers: { Authorization: `Bearer ${user1Login.accessToken}` }, data: deskBody },
  );
  expect(sess2.status(), `D5b desk session 应 403：${await sess2.text().catch(() => '')}`)
    .toBe(403);
  const sess2Body = await sess2.json().catch(() => ({})) as { errorCode?: string };
  expect(sess2Body.errorCode, 'D5b 错误码应为 EMPLOYEE_GRANT_MISSING')
    .toBe('EMPLOYEE_GRANT_MISSING');
  ev.apiAssertions.deskSessionAfterRevoke = {
    status: sess2.status(), errorCode: sess2Body.errorCode,
  };
  log(ev, 'D5b done: desk session 403 EMPLOYEE_GRANT_MISSING');

  // ── 证据收尾 ─────────────────────────────────────────────────────────────
  ev.gaps.push(
    '本旅程未启动执行器/LLM：desk session 只验证授权闸门放行/拒绝与会话/线程落库，'
    + '不证明模型回复、工具调用或审批闭环。用户为 API 前置创建（§5.1 账号导入不在本程），'
    + 'ADMIN 登录、员工详情、批量授权/撤销弹窗的勾选与提交均走真 UI。',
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
