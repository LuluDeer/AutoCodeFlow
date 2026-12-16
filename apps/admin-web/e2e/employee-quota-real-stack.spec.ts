/**
 * 员工配额治理 v2 · 真栈浏览器 L4 旅程（切片 D，Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis）。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium；手工执行：
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *   cd apps/admin-api && npm run build
 *   cd apps/admin-web && npx playwright test \
 *     -c scripts/playwright.employee-quota-real.config.ts
 *
 * ## 旅程（契约 docs/plan/employee-quota-v2.md §2.4 D1–D5）
 *   D1 ADMIN 经真 API 幂等就位：只读能力 → 员工 → 已发布版本 → 业务用户 →
 *      active grant（dailyRuns=1）。每次运行用独立名字，避免同日旧会话占用日配额；
 *   D2 业务用户真 UI 登录 → 工作台「我的员工」行显示「今日剩余 1 次」→ 提交
 *      （agent_session 行 +1、徽标 0）；
 *   D3 再提交 → 429 → 业务化文案（不含员工 UUID / dailyRuns 原码）→ 行数不变；
 *   D4 ADMIN 真 UI 登录 → 员工详情 → 授权列表 →「调整配额」→ dailyRuns=2 → 保存
 *      → 不刷新页面的情况下 UI 回读「每日 2」（证明走的是 UI 点击而非 API 直改）；
 *   D5 业务用户刷新工作台 →「今日剩余 1 次」→ 再提交 → 会话行再 +1。
 *
 * ## 不需要 LLM
 *   配额闸门在模型调用前；不启动执行器/LLM。模型未执行记入 evidence.gaps，
 *   不作为旅程失败条件；session 行级副作用是硬断言。
 *
 * ## 反假绿
 *   D4 若绕过 UI 直接 PATCH，则「调整按钮点击 → PATCH 请求 → UI 回读」三处断言
 *   至少一处转红；D5 的「今日剩余 1 次」也随之转红。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page, type APIRequestContext } from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3109';
// ADMIN 口令按既有真栈套件口径由进程 env 注入（本机 dev 库 seed 值与当前 .env
// 占位可能不同）；不把口令写进仓库，默认仅保留 CI 约定值。
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD
  ?? process.env.E2E_INITIAL_ADMIN_PASSWORD
  ?? 'admin123';
const DEMO_PASS = process.env.ACF_QUOTA_USER_PASSWORD ?? 'Quota2@123456';
const READONLY_KEY = 'report.daily';
const REMAINING_1 = '今日剩余 1 次';
const REMAINING_0 = '今日剩余 0 次';
const QUOTA_BUSINESS_TEXT = '今日次数已用完，请稍后或联系管理员';
const DAILY_1 = '每日 1';
const DAILY_2 = '每日 2';

const SHOT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', 'artifacts', 'verification', 'employee-quota-v2', 'browser',
);
const RUN_TAG = process.env.ACF_QUOTA_RUN_TAG ??
  `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

interface Evidence {
  startedAt: string;
  finishedAt?: string;
  project: string;
  runTag: string;
  steps: string[];
  apiAssertions: Record<string, unknown>;
  sessionsBefore: number;
  sessionsAfterFirst: number;
  sessionsAfterRejected: number;
  sessionsAfterTopUp: number;
  quotaBefore: Record<string, unknown>;
  quotaAfter: Record<string, unknown>;
  pageTexts: Record<string, string>;
  gaps: string[];
  screenshots: string[];
  pageErrors: string[];
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[quota-v2] ${msg}`);
}

function slug(project: string): string {
  return project.includes('narrow') ? 'narrow' : 'desktop';
}

async function unwrap<T = unknown>(resp: Awaited<ReturnType<APIRequestContext['post']>>): Promise<T> {
  const body = await resp.json().catch(() => ({}));
  return (body?.data ?? body) as T;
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

function listRows(raw: unknown): unknown[] {
  const outer = (raw && typeof raw === 'object' && 'data' in raw ? (raw as { data?: unknown }).data : raw) as unknown;
  const inner = outer && typeof outer === 'object' && 'data' in outer ? (outer as { data?: unknown }).data : outer;
  const rows = Array.isArray(inner) ? inner : (outer as { items?: unknown[]; list?: unknown[] })?.items
    ?? (outer as { list?: unknown[] })?.list;
  return Array.isArray(rows) ? rows : [];
}

async function browserLogin(page: Page, username: string, password: string) {
  await page.goto('/login');
  await page.locator('input[autocomplete="username"]').fill(username);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.locator('form button[type="submit"], button[type="submit"]').click();
  await page.waitForURL(/\/workbench(?:\?|$)/, { timeout: 20_000 });
}

/** 窄屏工位栏是抽屉，桌面端按钮 CSS 隐藏；以 isVisible 为准。 */
async function openRailIfNeeded(page: Page) {
  const section = page.getByTestId('workbench-employees');
  // 抽屉已开（或桌面常驻）时绝不能再点 toggle——那会把抽屉关掉。
  if (await section.isVisible().catch(() => false)) return;
  const toggle = page.getByTestId('workbench-rail-toggle');
  if (await toggle.isVisible().catch(() => false)) {
    await toggle.click();
    await expect(section).toBeVisible({ timeout: 10_000 });
  }
}

async function closeRailDrawer(page: Page) {
  const drawer = page.getByRole('dialog').filter({ has: page.getByTestId('workbench-employees') });
  if (!(await drawer.isVisible().catch(() => false))) return;
  await drawer.getByRole('button', { name: '关闭' }).click();
  await expect(drawer).toBeHidden({ timeout: 10_000 });
}

/** 无 LLM/执行器时首场会话会进入终态；handleSend 对终态直接吞掉提交。
 *  员工工位每次提交本就是「新会话」，故按真实用户路径先点「发起任务」清终态。 */
async function resetWorkbench(page: Page) {
  const startTask = page.getByTestId('workbench-start-task');
  if (await startTask.isVisible().catch(() => false)) {
    await startTask.click();
    await page.waitForTimeout(200);
  }
}

async function selectEmployee(page: Page, employeeName: string) {
  await openRailIfNeeded(page);
  const section = page.getByTestId('workbench-employees');
  await expect(section, '非空工位列表必须渲染员工区').toBeVisible({ timeout: 20_000 });
  const row = section.getByTestId('workbench-rail-employee').filter({ hasText: employeeName });
  await expect(row, `工位行 ${employeeName} 应存在`).toHaveCount(1);
  await row.click();
  await closeRailDrawer(page);
  await expect(page.getByTestId('workbench-composer-input'), '点击进入草稿态后应出现输入框').toBeVisible();
}

async function shot(page: Page, ev: Evidence, name: string) {
  mkdirSync(SHOT_DIR, { recursive: true });
  const file = join(SHOT_DIR, `${slug(ev.project)}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  ev.screenshots.push(file);
}

async function sessionCount(
  request: APIRequestContext, employeeId: string, token: string,
): Promise<number> {
  const resp = await request.get(`${API_BASE}/api/employee-desk/${employeeId}/sessions`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(resp.status(), `list sessions: ${await resp.text().catch(() => '')}`).toBe(200);
  return listRows(await resp.json()).length;
}

async function grantQuota(
  request: APIRequestContext, employeeId: string, token: string,
): Promise<Record<string, unknown>> {
  const resp = await request.get(`${API_BASE}/api/employees/${employeeId}/grants`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(resp.status(), `list grants: ${await resp.text().catch(() => '')}`).toBe(200);
  const rows = listRows(await resp.json()) as { quota?: Record<string, unknown> }[];
  expect(rows.length, 'grant should exist').toBeGreaterThan(0);
  return rows[0]?.quota ?? {};
}

/** D1：真 API 幂等就位（能力 → 员工 → 发布版本 → 业务用户 → active grant dailyRuns=1）。 */
async function provisionAsAdmin(
  request: APIRequestContext, ev: Evidence, suffix: string,
) {
  const admin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
  const hdr = { Authorization: `Bearer ${admin.accessToken}` };
  const employeeName = `quota2-${slug(ev.project)}-${suffix}`;
  const demoUser = `quota2-u-${slug(ev.project)}-${suffix}`;

  // 1) 只读能力：已存在复用，缺失创建。
  const capsResp = await request.get(`${API_BASE}/api/capabilities`, { headers: hdr });
  expect(capsResp.status()).toBe(200);
  const caps = listRows(await capsResp.json());
  if (!caps.some((c) => (c as { key?: string }).key === READONLY_KEY)) {
    const r = await request.post(`${API_BASE}/api/capabilities`, {
      headers: hdr,
      data: {
        key: READONLY_KEY,
        kind: 'skill',
        label: '只读日报',
        visibility: 'global',
        manifest: { name: READONLY_KEY, description: '只读日报能力' },
      },
    });
    expect(r.status(), `create capability: ${await r.text().catch(() => '')}`).toBe(201);
  }
  log(ev, `capability ready: ${READONLY_KEY}`);

  // 2) 员工（本 run 独立命名，保证当日用量从 0 起）。
  const empResp = await request.get(`${API_BASE}/api/employees`, { headers: hdr });
  expect(empResp.status()).toBe(200);
  const emps = listRows(await empResp.json());
  let employee = emps.find((e) => (e as { name?: string }).name === employeeName) as
    | { id: string } | undefined;
  if (!employee) {
    const r = await request.post(`${API_BASE}/api/employees`, {
      headers: hdr,
      data: { name: employeeName, title: '配额验收工位' },
    });
    expect(r.status(), `create employee: ${await r.text().catch(() => '')}`).toBe(201);
    employee = (await unwrap(r)) as { id: string };
  }
  log(ev, `employee ready: ${employee!.id}`);

  // 3) 已发布版本。
  const verResp = await request.get(`${API_BASE}/api/employees/${employee!.id}/versions`, { headers: hdr });
  expect(verResp.status()).toBe(200);
  const versions = listRows(await verResp.json()) as { id: string; status: string }[];
  let published = versions.find((v) => v.status === 'published');
  if (!published) {
    const draft = await request.post(`${API_BASE}/api/employees/${employee!.id}/versions`, {
      headers: hdr,
      data: {
        personaPrompt: '[demo] 你是配额验收工位，按授权能力范围生成只读日报。',
        capabilitySet: [READONLY_KEY],
        changelog: 'quota2 seed',
      },
    });
    expect(draft.status(), `create version: ${await draft.text().catch(() => '')}`).toBe(201);
    const draftRow = (await unwrap(draft)) as { id: string };
    const pub = await request.post(
      `${API_BASE}/api/employees/${employee!.id}/versions/${draftRow.id}/publish`,
      { headers: hdr, data: { changelog: 'quota2 publish' } },
    );
    expect(pub.status(), `publish version: ${await pub.text().catch(() => '')}`).toBe(201);
    published = (await unwrap(pub)) as { id: string; status: string };
  }
  log(ev, `published version ready: ${published.id}`);

  // 4) 业务用户（独立用户名，避免与既有工位套件的当日用量串味）。
  const usersResp = await request.get(`${API_BASE}/api/users`, { headers: hdr });
  expect(usersResp.status()).toBe(200);
  const users = listRows(await usersResp.json()) as { id: number; username: string }[];
  let user = users.find((u) => u.username === demoUser);
  if (!user) {
    const r = await request.post(`${API_BASE}/api/users`, {
      headers: hdr,
      data: {
        username: demoUser,
        email: `${demoUser}@autoflow.local`,
        password: DEMO_PASS,
        role: 'user',
      },
    });
    expect(r.status(), `create user: ${await r.text().catch(() => '')}`).toBe(201);
    user = (await unwrap(r)) as { id: number; username: string };
  } else {
    await request.patch(`${API_BASE}/api/users/${user.id}`, {
      headers: hdr, data: { password: DEMO_PASS },
    });
  }
  log(ev, `business user ready: ${user.id}`);

  // 5) active grant，配额 dailyRuns=1。
  const grantsResp = await request.get(`${API_BASE}/api/employees/${employee!.id}/grants`, { headers: hdr });
  expect(grantsResp.status()).toBe(200);
  const grants = listRows(await grantsResp.json()) as {
    id: string; userId: number; status: string; quota?: Record<string, unknown>;
  }[];
  let grant = grants.find((g) => g.status === 'active' && Number(g.userId) === user!.id);
  if (!grant) {
    const r = await request.post(`${API_BASE}/api/employees/${employee!.id}/grants`, {
      headers: hdr,
      data: {
        principalKind: 'user',
        userId: user!.id,
        capabilitySubset: [],
        quota: { dailyRuns: 1 },
      },
    });
    expect(r.status(), `create grant: ${await r.text().catch(() => '')}`).toBe(201);
    grant = (await unwrap(r)) as { id: string; userId: number; status: string };
  } else {
    // 幂等复位：若历史 run 遗留了别的配额，用真 API 恢复起点（D4 之后的改动仍必须走 UI）。
    const r = await request.patch(
      `${API_BASE}/api/employees/${employee!.id}/grants/${grant.id}/quota`,
      { headers: hdr, data: { dailyRuns: 1, monthlyRuns: null, maxActive: null } },
    );
    expect([200, 201], `reset quota: ${await r.text().catch(() => '')}`).toContain(r.status());
  }
  log(ev, `grant ready: ${grant.id} (dailyRuns=1)`);

  const userLogin = await apiLogin(request, demoUser, DEMO_PASS);
  const quota = await grantQuota(request, employee!.id, admin.accessToken);
  expect(Number(quota['dailyRuns']), 'D1 起点必须是 dailyRuns=1').toBe(1);

  ev.apiAssertions.provision = {
    employeeId: employee!.id,
    employeeName,
    demoUser,
    userId: user!.id,
    grantId: grant.id,
    capabilityKey: READONLY_KEY,
    publishedVersionId: published.id,
  };
  return {
    employeeId: employee!.id,
    employeeName,
    demoUser,
    userId: user!.id,
    grantId: grant.id,
    adminToken: admin.accessToken,
    userToken: userLogin.accessToken,
  };
}

/** 桌面为 antd Table 行；窄屏为 MobileGrantCards（.ant-card）。
 *  必须按「用户 ID」列头圈定授权表：裸 userId 数字可能命中带时间戳的员工名。 */
function grantContainer(page: Page, userId: number) {
  const grantTable = page.locator('.ant-table').filter({
    has: page.getByRole('columnheader', { name: '用户 ID' }),
  });
  const tableRow = grantTable.locator('td').getByText(String(userId), { exact: true })
    .locator('xpath=ancestor::tr[1]');
  return tableRow.count().then((n) => (
    n > 0
      ? tableRow.first()
      : page.locator('.ant-card').filter({
        hasText: new RegExp(`用户 ID\\s*[:：]\\s*${userId}(?!\\d)`),
      }).first()
  ));
}

test('员工配额 v2 真栈 L4：D1→D5 会话行副作用 + 业务文案 + UI 提额', async (
  { page, request }, testInfo,
) => {
  const ev: Evidence = {
    startedAt: new Date().toISOString(),
    project: testInfo.project.name,
    runTag: `${RUN_TAG}-${slug(testInfo.project.name)}`,
    steps: [],
    apiAssertions: {},
    sessionsBefore: -1,
    sessionsAfterFirst: -1,
    sessionsAfterRejected: -1,
    sessionsAfterTopUp: -1,
    quotaBefore: {},
    quotaAfter: {},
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

  // ── D1 ADMIN 真 API 幂等就位 ─────────────────────────────────────────────
  const p = await provisionAsAdmin(request, ev, ev.runTag);
  ev.apiAssertions.provision = ev.provision;
  ev.quotaBefore = await grantQuota(request, p.employeeId, p.adminToken);
  ev.sessionsBefore = await sessionCount(request, p.employeeId, p.userToken);
  expect(ev.sessionsBefore, 'D1 起点：该员工 × 用户当日会话为 0').toBe(0);
  log(ev, `D1 ready: sessionsBefore=${ev.sessionsBefore}, quotaBefore=${JSON.stringify(ev.quotaBefore)}`);

  // ── D2 业务用户真 UI 登录 → 徽标 1 → 提交（会话 +1、徽标 0）──────────────
  await browserLogin(page, p.demoUser, DEMO_PASS);
  await page.goto('/workbench');
  await page.getByTestId('workbench-shell').waitFor({ timeout: 20_000 });
  await openRailIfNeeded(page);
  const row = page.getByTestId('workbench-employees')
    .getByTestId('workbench-rail-employee').filter({ hasText: p.employeeName });
  await expect(row, '工位行必须可见').toBeVisible({ timeout: 20_000 });
  await expect(row.getByTestId('workbench-employee-remaining'),
    `D2 期望徽标 ${REMAINING_1}`).toHaveText(REMAINING_1, { timeout: 20_000 });
  ev.pageTexts.d2Badge = await row.getByTestId('workbench-employee-remaining').innerText();
  await shot(page, ev, 'd2-remaining-1');

  await selectEmployee(page, p.employeeName);
  const post1 = page.waitForResponse(
    (r) => r.url().includes('/employee-desk/') && r.url().endsWith('/sessions')
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await page.getByTestId('workbench-composer-input').fill('配额验收：生成一份只读日报');
  await page.getByTestId('workbench-send').click();
  const firstResp = await post1;
  expect(firstResp.status(), `第一次提交应 201：${await firstResp.text().catch(() => '')}`).toBe(201);
  await expect.poll(async () => sessionCount(request, p.employeeId, p.userToken), { timeout: 20_000 })
    .toBe(ev.sessionsBefore + 1);
  ev.sessionsAfterFirst = await sessionCount(request, p.employeeId, p.userToken);
  await openRailIfNeeded(page); // 窄屏抽屉在选员工后收起，读徽标前重新展开
  await expect(row.getByTestId('workbench-employee-remaining'),
    `D2 提交后徽标 ${REMAINING_0}`).toHaveText(REMAINING_0, { timeout: 20_000 });
  ev.pageTexts.d2BadgeAfter = await row.getByTestId('workbench-employee-remaining').innerText();
  ev.apiAssertions.d2PostStatus = firstResp.status();
  log(ev, `D2 done: sessions=${ev.sessionsAfterFirst}, badge=${ev.pageTexts.d2BadgeAfter}`);

  // ── D3 再提交 → 429 + 业务文案 + 行数不变 ────────────────────────────────
  await closeRailDrawer(page); // D2 徽标检查后抽屉仍开着，先收起才能点顶栏
  await resetWorkbench(page);
  log(ev, 'D3: resetWorkbench done');
  await selectEmployee(page, p.employeeName);
  log(ev, 'D3: selectEmployee done');
  const post2 = page.waitForResponse(
    (r) => r.url().includes('/employee-desk/') && r.url().endsWith('/sessions')
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await page.getByTestId('workbench-composer-input').fill('配额验收：第二次提交应被闸门拦住');
  log(ev, 'D3: composer filled');
  await page.getByTestId('workbench-send').click();
  log(ev, 'D3: send clicked');
  const rejectedResp = await post2;
  expect(rejectedResp.status(), `第二次提交应 429：${await rejectedResp.text().catch(() => '')}`).toBe(429);
  const rejectedBody = await rejectedResp.json().catch(() => ({}));
  expect(rejectedBody?.errorCode ?? (rejectedBody as { data?: { errorCode?: string } })?.data?.errorCode)
    .toBe('EMPLOYEE_QUOTA_EXCEEDED');

  const banner = page.getByTestId('workbench-page')
    .getByRole('alert').filter({ hasText: QUOTA_BUSINESS_TEXT });
  await expect(banner, 'D3 应显示业务化配额文案').toBeVisible({ timeout: 20_000 });
  const bannerText = await banner.innerText();
  const toastText = await page.locator('.ant-message-notice').allInnerTexts().catch(() => []);
  const quotaVisibleText = [bannerText, ...toastText].join('\n');
  ev.pageTexts.d3BusinessText = bannerText;
  ev.pageTexts.d3VisibleQuotaTexts = quotaVisibleText;
  expect(quotaVisibleText, '业务文案不得泄露员工 UUID').not.toContain(p.employeeId);
  expect(quotaVisibleText.toLowerCase(), '业务文案不得出现 dailyRuns 原码').not.toContain('dailyruns');
  expect(quotaVisibleText, '业务文案不得出现 monthlyRuns 原码').not.toContain('monthlyRuns');
  await shot(page, ev, 'd3-quota-business-text');

  await expect.poll(async () => sessionCount(request, p.employeeId, p.userToken), { timeout: 15_000 })
    .toBe(ev.sessionsAfterFirst);
  ev.sessionsAfterRejected = await sessionCount(request, p.employeeId, p.userToken);
  expect(ev.sessionsAfterRejected, '429 后 agent_session 行数不得增加').toBe(ev.sessionsAfterFirst);
  ev.apiAssertions.d3 = {
    postStatus: rejectedResp.status(),
    errorCode: 'EMPLOYEE_QUOTA_EXCEEDED',
    detail: rejectedBody?.detail ?? (rejectedBody as { data?: { detail?: unknown } })?.data?.detail ?? null,
  };
  log(ev, `D3 done: 429 + 业务文案，sessions=${ev.sessionsAfterRejected}`);

  // ── D4 ADMIN 真 UI 登录 → 授权列表「调整配额」→ dailyRuns=2 ─────────────
  // 清掉业务用户 localStorage 身份再登 ADMIN（同一 page 复用）。
  await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.includes('auth')) localStorage.removeItem(k);
  });
  await browserLogin(page, ADMIN_USER, ADMIN_PASS);
  await page.goto(`/employees/${p.employeeId}`);
  await expect(page.getByText('授权管理', { exact: false }).first()).toBeVisible({ timeout: 20_000 });

  const container = await grantContainer(page, p.userId);
  await expect(container, '应定位到该业务用户的授权行/卡').toBeVisible({ timeout: 20_000 });
  await expect(container).toContainText(DAILY_1);
  const adjustBtn = container.getByRole('button', { name: '调整配额' });
  await expect(adjustBtn, 'active grant 必须有「调整配额」入口').toBeVisible();

  const quotaPatch = page.waitForResponse(
    (r) => r.url().includes(`/api/employees/${p.employeeId}/grants/${p.grantId}/quota`)
      && r.request().method() === 'PATCH',
    { timeout: 30_000 },
  );
  await adjustBtn.click();
  const modal = page.locator('.ant-modal:visible');
  await expect(modal, '调整配额弹窗应打开').toBeVisible({ timeout: 15_000 });
  await expect(modal).toContainText('调整授权配额');
  const dailyInput = modal.locator('input#dailyRuns');
  // B-2：弹窗必须预填当前 dailyRuns=1（B 已修 antd v6 晚挂载时序）。
  await expect(dailyInput, '弹窗应预填当前 dailyRuns=1').toHaveValue('1', { timeout: 10_000 });
  ev.pageTexts.d4PrefilledDailyRuns = await dailyInput.inputValue();
  await dailyInput.fill('2');
  await modal.getByRole('button', { name: /保\s*存/ }).click();
  const patchResp = await quotaPatch;
  expect(patchResp.status(), `PATCH 配额应 200：${await patchResp.text().catch(() => '')}`).toBe(200);

  // 反假绿核心：不刷新页面，列表必须因 UI 的 fetchGrants() 回读为新配额。
  // 若绕过 UI 用 API 直改，此断言（以及下面的 UI 文案）会转红。
  await expect(container, 'UI 保存后列表应立即回读新配额（不刷新页面）')
    .toContainText(DAILY_2, { timeout: 20_000 });
  ev.pageTexts.d4QuotaAfterUiSave = await container.innerText();
  ev.quotaAfter = await grantQuota(request, p.employeeId, p.adminToken);
  expect(Number(ev.quotaAfter['dailyRuns']), '真 API 回读 dailyRuns=2').toBe(2);
  ev.apiAssertions.d4PatchStatus = patchResp.status();
  await shot(page, ev, 'd4-quota-2-in-ui');
  log(ev, `D4 done: UI 点击改配额 1→2，quotaAfter=${JSON.stringify(ev.quotaAfter)}`);

  // ── D5 业务用户刷新工作台 → 徽标 1 → 再提交 → 会话再 +1 ─────────────────
  await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.includes('auth')) localStorage.removeItem(k);
  });
  await browserLogin(page, p.demoUser, DEMO_PASS);
  await page.goto('/workbench');
  await page.getByTestId('workbench-shell').waitFor({ timeout: 20_000 });
  await openRailIfNeeded(page);
  const row5 = page.getByTestId('workbench-employees')
    .getByTestId('workbench-rail-employee').filter({ hasText: p.employeeName });
  await expect(row5.getByTestId('workbench-employee-remaining'),
    `D5 提额后期望徽标 ${REMAINING_1}`).toHaveText(REMAINING_1, { timeout: 20_000 });
  ev.pageTexts.d5Badge = await row5.getByTestId('workbench-employee-remaining').innerText();
  await shot(page, ev, 'd5-remaining-after-topup');

  await selectEmployee(page, p.employeeName);
  const post3 = page.waitForResponse(
    (r) => r.url().includes('/employee-desk/') && r.url().endsWith('/sessions')
      && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await page.getByTestId('workbench-composer-input').fill('配额验收：提额后第三次提交应成功');
  await page.getByTestId('workbench-send').click();
  const topUpResp = await post3;
  expect(topUpResp.status(), `提额后提交应 201：${await topUpResp.text().catch(() => '')}`).toBe(201);
  await expect.poll(async () => sessionCount(request, p.employeeId, p.userToken), { timeout: 20_000 })
    .toBe(ev.sessionsAfterRejected + 1);
  ev.sessionsAfterTopUp = await sessionCount(request, p.employeeId, p.userToken);
  expect(ev.sessionsAfterTopUp, '提额后 agent_session 行数应再 +1')
    .toBe(ev.sessionsAfterRejected + 1);
  await openRailIfNeeded(page); // 窄屏选员工后抽屉收起
  await expect(row5.getByTestId('workbench-employee-remaining'),
    `D5 提交后徽标回到 ${REMAINING_0}`).toHaveText(REMAINING_0, { timeout: 20_000 });
  ev.apiAssertions.d5PostStatus = topUpResp.status();
  log(ev, `D5 done: sessions=${ev.sessionsAfterTopUp}`);

  // 证据收尾。
  ev.gaps.push(
    '本旅程未启动执行器/LLM：配额闸门在模型调用前；三次 POST 均只验证 agent_session 行级副作用，'
    + '未证明模型调用、工具执行、审批回放在真栈中闭环。',
  );
  ev.pageErrors = pageErrors.map((e) => String(e));
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
  ev.finishedAt = new Date().toISOString();
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(join(SHOT_DIR, `evidence-${slug(testInfo.project.name)}.json`), JSON.stringify(ev, null, 2));
  expect(ev.screenshots.length, '每视口截图 ≤4（双视口合计 ≤8）').toBeLessThanOrEqual(4);
});
