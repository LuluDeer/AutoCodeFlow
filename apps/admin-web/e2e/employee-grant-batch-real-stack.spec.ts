/**
 * 数字员工批量授权 v1 · 真栈浏览器 L4 旅程（切片 D）。
 * Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis；不启动 LLM/执行器。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium。手工执行：
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *   cd apps/admin-api && npm run build        # 旧 dist 没有批量端点，必须重建
 *   export ACF_ADMIN_PASSWORD='<本机 dev 库 admin 口令>'
 *   cd apps/admin-web && npx playwright test \
 *     -c scripts/playwright.employee-grant-batch.config.ts
 *
 * ## 旅程（契约 docs/plan/employee-grant-batch-v1.md §2.4）
 *   D1 真 API 幂等就位：ADMIN 登录 → 新建独立员工 + 2 个已有用户，起点 grant 行数 0；
 *   D2 ADMIN 真 UI 登录 → 员工详情 →「批量授权」→ 弹窗内**勾选 2 人** → 确认发放
 *      → 真 API 回读该员工 grant 行数 0→2（userIds 逐字核对、capabilitySubset=[]）；
 *   D3 同批再开弹窗勾选同样 2 人 → 提交 → UI 成功提示 `created=0, skipped=2`
 *      → 真库行数不变（幂等，既有行不被覆盖）。
 *   双视口 desktop/narrow 各跑一遍；每视口截图 ≤3（合计 ≤6）+ evidence JSON。
 *
 * ## 反假绿（契约 §4）
 *   把上述两次「弹窗内 UI checkbox 勾选」改成 API 直提交（绕过 UI 选择），
 *   `SELECTED_RE`（「弹窗内已选 2 人」）与 `CONFIRM_RE` 断言必须转红；
 *   还原后复跑必须全绿。此外 D2/D3 的 POST 请求体 userIds 必须与 UI 勾选的 2 人一致。
 *
 * ## 边界
 *   本程只到授权写面；用户创建/登录走真 API 前置（§5.1 账号导入不在本程），
 *   ADMIN 登录、员工详情、弹窗勾选与提交均走真 UI。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect, test, type Page, type Locator, type Response, type APIRequestContext,
} from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3111';
// ADMIN 口令按既有真栈套件口径由进程 env 注入（本机 dev 库 seed 值与当前 .env
// 占位可能不同）；不把口令写进仓库，默认仅保留 CI 约定值。
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD
  ?? process.env.E2E_INITIAL_ADMIN_PASSWORD
  ?? 'admin123';
const BATCH_USER_PASS = process.env.ACF_BATCH_USER_PASSWORD ?? 'Batch2@123456';

const SHOT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', 'artifacts', 'verification', 'employee-grant-batch-v1', 'browser',
);
const RUN_TAG = process.env.ACF_GRANT_BATCH_RUN_TAG ??
  `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

// 真 UI 文案（employeeDetail.zh.ts，页面以 autoflow-lang=zh 注入）。
const BATCH_TRIGGER = '批量授权';
const MODAL_TITLE = '批量发放员工授权';
const OK_LABEL = '确认发放';
const SEARCH_PLACEHOLDER = '按用户名 / 姓名搜索用户';
/** 反假绿锚点：只有 UI checkbox 真的勾了 2 人，弹窗才会显示这一行。 */
const SELECTED_RE = /已选\s*2\s*\/\s*200\s*名用户/;
const CONFIRM_RE = /将向\s*2\s*名用户发放/;
const DONE_FIRST = '批量授权完成：新建 2 条，跳过 0 条';
const DONE_SECOND = '批量授权完成：新建 0 条，跳过 2 条';

interface BatchResp {
  created: number;
  skipped: number;
  createdGrantIds: string[];
  skippedUserIds: number[];
}
interface GrantRow {
  id: string;
  userId: number | string;
  status: string;
  capabilitySubset?: string[];
  quota?: Record<string, unknown>;
  grantedBy?: string | null;
}
interface Evidence {
  startedAt: string;
  finishedAt?: string;
  project: string;
  runTag: string;
  steps: string[];
  apiAssertions: Record<string, unknown>;
  employeeId: string;
  employeeName: string;
  userIds: number[];
  usernames: string[];
  grantsBefore: number;
  grantsAfterFirst: number;
  grantsAfterSecond: number;
  pageTexts: Record<string, string>;
  gaps: string[];
  screenshots: string[];
  pageErrors: string[];
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[grant-batch-v1] ${msg}`);
}
function slug(project: string): string {
  return project.includes('narrow') ? 'narrow' : 'desktop';
}
async function unwrap<T = unknown>(resp: Response): Promise<T> {
  const body = await resp.json().catch(() => ({}));
  return (body?.data ?? body) as T;
}
function listRows(raw: unknown): unknown[] {
  const outer = (raw && typeof raw === 'object' && 'data' in raw ? (raw as { data?: unknown }).data : raw) as unknown;
  const inner = outer && typeof outer === 'object' && 'data' in outer ? (outer as { data?: unknown }).data : outer;
  const rows = Array.isArray(inner) ? inner : (outer as { items?: unknown[]; list?: unknown[] })?.items
    ?? (outer as { list?: unknown[] })?.list;
  return Array.isArray(rows) ? rows : [];
}
async function apiLogin(request: APIRequestContext, username: string, password: string) {
  const resp = await request.post(`${API_BASE}/api/auth/login`, {
    data: { username, password },
  });
  expect([200, 201], `login ${username} status: ${await resp.text().catch(() => '')}`).toContain(resp.status());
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
function activeForUsers(rows: GrantRow[], userIds: number[]): GrantRow[] {
  const wanted = new Set(userIds.map(Number));
  return rows.filter((r) => r.status === 'active' && wanted.has(Number(r.userId)));
}
function batchModal(page: Page): Locator {
  return page.locator('.ant-modal:visible').filter({ hasText: MODAL_TITLE }).first();
}
/** 真 UI 勾选：一次搜索同时框出本 run 的 2 名用户，逐个点 antd checkbox。
 *  不要在两次点击之间改搜索词——antd Table 换 dataSource 会丢掉前一次勾选。 */
async function selectBothUsers(
  page: Page, modal: Locator, query: string, usernames: string[], ev: Evidence,
) {
  const search = modal.getByPlaceholder(SEARCH_PLACEHOLDER);
  await search.fill(query);
  const rows = modal.locator('.ant-table-tbody tr.ant-table-row');
  await expect(rows, `搜索 ${query} 应恰好框出本 run 的 2 名用户`).toHaveCount(2, { timeout: 15_000 });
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
function sorted(ids: number[]): number[] {
  return [...ids].sort((a, b) => a - b);
}

/** D1：真 API 幂等就位——全新员工 + 2 个已有用户，起点 grant 行数为 0。 */
async function provisionAsAdmin(
  request: APIRequestContext, ev: Evidence, suffix: string,
) {
  const admin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
  const hdr = { Authorization: `Bearer ${admin.accessToken}` };
  const label = slug(ev.project);
  // 每次运行都新建独立员工（随机后缀），天然保证起点 0 行、重跑不串味。
  const userQuery = `gbatch-${label}-${suffix}`;
  const employeeName = `${userQuery}-emp`;
  const usernames = [`${userQuery}-u1`, `${userQuery}-u2`];

  const empResp = await request.post(`${API_BASE}/api/employees`, {
    headers: hdr,
    data: { name: employeeName, title: '批量授权验收工位' },
  });
  expect(empResp.status(), `create employee: ${await empResp.text().catch(() => '')}`).toBe(201);
  const employee = await unwrap<{ id: string }>(empResp);
  log(ev, `employee ready: ${employee.id}`);

  const userIds: number[] = [];
  for (const username of usernames) {
    const r = await request.post(`${API_BASE}/api/users`, {
      headers: hdr,
      data: {
        username,
        email: `${username}@autoflow.local`,
        password: BATCH_USER_PASS,
        role: 'user',
      },
    });
    expect(r.status(), `create user ${username}: ${await r.text().catch(() => '')}`).toBe(201);
    const user = await unwrap<{ id: number }>(r);
    userIds.push(user.id);
    log(ev, `user ready: ${username} (id=${user.id})`);
  }

  const rows = await grantRows(request, employee.id, admin.accessToken);
  expect(rows.length, '全新员工起点 grant 行数必须为 0').toBe(0);
  return {
    employeeId: employee.id,
    employeeName,
    usernames,
    userQuery,
    userIds,
    adminToken: admin.accessToken,
  };
}

test('批量授权 v1 真栈 L4：UI 勾选 → 真库 +2 → 同批幂等 skipped=2', async (
  { page, request }, testInfo,
) => {
  const ev: Evidence = {
    startedAt: new Date().toISOString(),
    project: testInfo.project.name,
    runTag: `${RUN_TAG}-${slug(testInfo.project.name)}-${Math.random().toString(36).slice(2, 6)}`,
    steps: [],
    apiAssertions: {},
    employeeId: '',
    employeeName: '',
    userIds: [],
    usernames: [],
    grantsBefore: -1,
    grantsAfterFirst: -1,
    grantsAfterSecond: -1,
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

  // ── D1 前置：真 API 就位 ─────────────────────────────────────────────────
  const p = await provisionAsAdmin(request, ev, ev.runTag);
  ev.employeeId = p.employeeId;
  ev.employeeName = p.employeeName;
  ev.userIds = p.userIds;
  ev.usernames = p.usernames;
  ev.grantsBefore = (await grantRows(request, p.employeeId, p.adminToken)).length;
  ev.apiAssertions.provision = {
    employeeId: p.employeeId,
    employeeName: p.employeeName,
    usernames: p.usernames,
    userIds: p.userIds,
    grantsBefore: ev.grantsBefore,
  };
  log(ev, `D1 ready: grantsBefore=${ev.grantsBefore}`);

  // ── D2 ADMIN 真 UI 登录 → 员工详情 → 弹窗内勾选 2 人 → 提交 ───────────────
  await browserLogin(page, ADMIN_USER, ADMIN_PASS);
  await page.goto(`/employees/${p.employeeId}`);
  await expect(page.getByText('授权管理', { exact: false }).first())
    .toBeVisible({ timeout: 20_000 });
  const trigger = page.getByRole('button', { name: BATCH_TRIGGER });
  await expect(trigger, '员工详情应有「批量授权」入口').toBeVisible({ timeout: 20_000 });
  await shot(page, ev, '1-detail-before');

  await trigger.click();
  const modal = batchModal(page);
  await expect(modal, '批量授权弹窗应打开').toBeVisible({ timeout: 15_000 });
  await expect(modal).toContainText(MODAL_TITLE);
  await selectBothUsers(page, modal, p.userQuery, p.usernames, ev);

  // 反假绿核心断言：UI 勾选必须真的发生。API 直提交会让这两条转红。
  await expect(modal.getByText(SELECTED_RE).first(), '弹窗内已选 2 人（反假绿锚点）')
    .toBeVisible({ timeout: 10_000 });
  await expect(modal.getByText(CONFIRM_RE).first(), '确认文案应写明向 2 名用户发放')
    .toBeVisible({ timeout: 10_000 });
  ev.pageTexts.selectedCounter = await modal.getByText(SELECTED_RE).first().innerText();
  ev.pageTexts.confirmText = await modal.getByText(CONFIRM_RE).first().innerText();
  await shot(page, ev, '2-selected-2-users');

  const post1 = page.waitForResponse(
    (r) => r.url().includes(`/api/employees/${p.employeeId}/grants/batch`)
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await modal.getByRole('button', { name: OK_LABEL }).click();
  const resp1 = await post1;
  expect(resp1.status(), `首次批量提交应 201：${await resp1.text().catch(() => '')}`).toBe(201);
  const body1 = await unwrap<BatchResp>(resp1);
  expect(body1.created, '首次应新建 2 条').toBe(2);
  expect(body1.skipped, '首次应跳过 0 条').toBe(0);
  expect(body1.createdGrantIds?.length, '返回 2 个新建 grant id').toBe(2);
  expect(body1.skippedUserIds ?? [], '首次无跳过用户').toEqual([]);
  const posted1 = JSON.parse(resp1.request().postData() ?? '{}') as { userIds?: number[] };
  expect(sorted(posted1.userIds ?? []), 'POST 载荷 userIds 必须等于 UI 勾选的 2 人')
    .toEqual(sorted(p.userIds));
  ev.apiAssertions.firstBatch = {
    status: resp1.status(), body: body1, requestUserIds: posted1.userIds,
  };

  await expect(page.locator('.ant-message-notice').filter({ hasText: DONE_FIRST }).first(),
    'UI 成功提示应为 created=2, skipped=0').toBeVisible({ timeout: 15_000 });
  ev.pageTexts.firstToast = DONE_FIRST;
  await expect.poll(
    async () => (await grantRows(request, p.employeeId, p.adminToken)).length,
    { timeout: 20_000 },
  ).toBe(ev.grantsBefore + 2);
  const after1 = await grantRows(request, p.employeeId, p.adminToken);
  ev.grantsAfterFirst = after1.length;
  const active1 = activeForUsers(after1, p.userIds);
  expect(active1.length, '真库应为这 2 人各新增 1 行 active grant').toBe(2);
  expect(sorted(active1.map((g) => Number(g.userId)))).toEqual(sorted(p.userIds));
  for (const g of active1) {
    expect(g.status).toBe('active');
    expect(g.capabilitySubset ?? [], '批量授权不收窄能力').toEqual([]);
  }
  ev.apiAssertions.activeGrantsAfterFirst = active1.map((g) => ({
    id: g.id, userId: g.userId, status: g.status,
    capabilitySubset: g.capabilitySubset, quota: g.quota, grantedBy: g.grantedBy,
  }));
  log(ev, `D2 done: grants ${ev.grantsBefore}→${ev.grantsAfterFirst}, created=2`);

  // ── D3 同批再提交：UI 显示 skipped=2，真库行数不变 ────────────────────────
  await expect(modal).toBeHidden({ timeout: 10_000 }); // 成功后组件关弹窗
  await trigger.click();
  const modal2 = batchModal(page);
  await expect(modal2).toContainText(MODAL_TITLE, { timeout: 15_000 });
  await selectBothUsers(page, modal2, p.userQuery, p.usernames, ev);
  await expect(modal2.getByText(SELECTED_RE).first(), '第二次也必须在弹窗内勾选 2 人')
    .toBeVisible({ timeout: 10_000 });
  const post2 = page.waitForResponse(
    (r) => r.url().includes(`/api/employees/${p.employeeId}/grants/batch`)
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await modal2.getByRole('button', { name: OK_LABEL }).click();
  const resp2 = await post2;
  expect(resp2.status(), `幂等再提交应 201：${await resp2.text().catch(() => '')}`).toBe(201);
  const body2 = await unwrap<BatchResp>(resp2);
  expect(body2.created, '幂等重提 created 必须为 0').toBe(0);
  expect(body2.skipped, '幂等重提 skipped 必须为 2').toBe(2);
  expect(sorted(body2.skippedUserIds ?? []), '跳过的正是这 2 人').toEqual(sorted(p.userIds));
  expect(body2.createdGrantIds ?? []).toEqual([]);
  ev.apiAssertions.secondBatch = { status: resp2.status(), body: body2 };

  await expect(page.locator('.ant-message-notice').filter({ hasText: DONE_SECOND }).first(),
    'UI 成功提示应为 created=0, skipped=2').toBeVisible({ timeout: 15_000 });
  ev.pageTexts.secondToast = DONE_SECOND;
  const after2 = await grantRows(request, p.employeeId, p.adminToken);
  ev.grantsAfterSecond = after2.length;
  expect(ev.grantsAfterSecond, '幂等重提后真库行数不得变化').toBe(ev.grantsAfterFirst);
  expect(activeForUsers(after2, p.userIds).length, '既有 active grant 不得被重复写入').toBe(2);
  await shot(page, ev, '3-idempotent-skipped-2');
  log(ev, `D3 done: grants unchanged=${ev.grantsAfterSecond}, skipped=2`);

  // ── 证据收尾 ─────────────────────────────────────────────────────────────
  ev.gaps.push(
    '本旅程未启动执行器/LLM：仅验证批量授权写面（真库 active grant 行级副作用 + 幂等跳过），'
    + '未证明发放后的会话/模型调用链路。用户为 API 前置创建（§5.1 账号导入不在本程），'
    + 'ADMIN 登录与员工详情/弹窗勾选/提交均走真 UI。',
  );
  ev.pageErrors = pageErrors.map((e) => String(e));
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
  ev.finishedAt = new Date().toISOString();
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(join(SHOT_DIR, `evidence-${slug(testInfo.project.name)}.json`), JSON.stringify(ev, null, 2));
  expect(ev.screenshots.length, '每视口截图 ≤3（双视口合计 ≤6）').toBeLessThanOrEqual(3);
});
