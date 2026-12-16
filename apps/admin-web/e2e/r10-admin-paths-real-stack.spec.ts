/**
 * 真栈浏览器 L4 验收（真 Chromium + 真 admin-api dist + 真 PG/Redis）。
 * CI：admin-web-e2e-authoritative job，`npx playwright test --config=playwright.r10-admin-paths.config.ts`；
 * 本机手工执行同命令（独立一次性 PG 库 + 自有 api/vite 进程）。
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- e2e 证据/响应形状逐点不同，宽松 JSON 面是刻意的 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { startR10Stack } from './r10-stack.helper';

/**
 * W11 · 第十批真浏览器验收（L4，真栈）。
 *
 * 两条管理路径：
 *  ① /workbench?view=cockpit&section=decisions
 *     真登录 ADMIN → DecisionsPanel 读真 GET /api/employee-decisions（空态也来自真 API，
 *     绝不硬编码 0）→ 全局刷新 / 面板刷新命中真 API → section 切到 org 后
 *     GET /api/employees/org-tree 的行在 DOM 中出现（真 POST /api/employees 造行）。
 *  ② /employee-quota-layers
 *     真列表加载 → 点「新建」弹窗 → UI PUT 一条 user 层 dailyRuns=2 →
 *     列表/API 双回读 → UI DELETE + 二次确认 → API 复查 0 残留。
 *
 * 栈：spec 自己调用 e2e/r10-stack.helper.ts，启动独立真 PostgreSQL 库、
 * docker Redis、真 admin-api dist、vite preview 生产包 + Playwright 自带 Chromium。
 * 与业务代码零耦合；被测页面/后端/docs/generated 一律不改。
 */
type Json = Record<string, any>;
type Stack = Awaited<ReturnType<typeof startR10Stack>>;

const RUN_DIR = process.env.ACF_R10_RUN_DIR ?? '/tmp/acf-browser-r10';
/** 反假绿：tautology 模式把关键断言写成恒真，并由 fail-closed 守卫强制转红。 */
const FALSE_GREEN_MODE = process.env.ACF_R10_FALSE_GREEN ?? '';
const TAUTOLOGY_PROBE = FALSE_GREEN_MODE === 'tautology';
const RUN_TAG = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

interface AssertionRecord {
  name: string;
  status: 'PASS' | 'FAIL';
  detail: Json;
  at: string;
}

interface Evidence {
  file: string;
  path: string;
  url: string;
  apiUrl: string;
  webUrl: string;
  database: string;
  browser: string;
  startedAt: string;
  finishedAt?: string;
  assertions: AssertionRecord[];
  screenshots: string[];
  gaps: string[];
}

let stack: Stack | undefined;
let bootError: string | undefined;
const evidences = new Map<string, Evidence>();

function mkdir(): void {
  mkdirSync(RUN_DIR, { recursive: true });
}

function writeJson(name: string, value: unknown): void {
  mkdir();
  writeFileSync(join(RUN_DIR, name), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function createEvidence(file: string, path: string, url = ''): Evidence {
  const ev: Evidence = {
    file,
    path,
    url,
    apiUrl: stack?.apiUrl ?? '',
    webUrl: stack?.webUrl ?? '',
    database: stack?.database ?? '',
    browser: 'Playwright Chromium (真浏览器，无 page.route / 无 mock)',
    startedAt: new Date().toISOString(),
    assertions: [],
    screenshots: [],
    gaps: [],
  };
  evidences.set(`${file}:${path}`, ev);
  return ev;
}

function push(ev: Evidence, name: string, status: 'PASS' | 'FAIL', detail: Json): void {
  ev.assertions.push({ name, status, detail, at: new Date().toISOString() });
}

function record(ev: Evidence, name: string, ok: boolean, detail: Json = {}): void {
  push(ev, name, ok ? 'PASS' : 'FAIL', detail);
  expect(ok, `${name}；evidence=${JSON.stringify(detail)}`).toBe(true);
}

function fail(ev: Evidence, name: string, detail: Json): void {
  push(ev, name, 'FAIL', detail);
}

async function shot(page: Page, ev: Evidence, name: string): Promise<void> {
  mkdir();
  const file = join(RUN_DIR, `${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  ev.screenshots.push(file);
}

async function apiCall<T = Json>(
  request: APIRequestContext,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  token?: string,
  data?: Json,
): Promise<{ status: number; body: T; raw: Json; url: string }> {
  const url = `${stack!.apiUrl}/api${path}`;
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const options = { headers, ...(data === undefined ? {} : { data }) };
  const resp = method === 'GET' ? await request.get(url, options)
    : method === 'POST' ? await request.post(url, options)
      : method === 'PUT' ? await request.put(url, options)
        : await request.delete(url, options);
  const text = await resp.text().catch(() => '');
  let parsed: Json;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { parseError: text.slice(0, 300) };
  }
  return {
    status: resp.status(),
    body: ((parsed?.data ?? parsed) as T),
    raw: parsed,
    url: resp.url(),
  };
}

function rowsOf(body: unknown): Json[] {
  const outer = (body && typeof body === 'object' ? body : {}) as Json;
  const data = outer.data ?? outer;
  const rows = Array.isArray(data) ? data : data?.data ?? data?.items ?? data?.list;
  return Array.isArray(rows) ? rows as Json[] : [];
}

function totalOf(body: unknown): number {
  const outer = (body && typeof body === 'object' ? body : {}) as Json;
  const data = outer.data ?? outer;
  const total = Number(data?.total ?? outer.total ?? -1);
  return Number.isFinite(total) ? total : -1;
}

async function apiLogin(request: APIRequestContext, ev: Evidence): Promise<string> {
  const resp = await apiCall<{ accessToken?: string }>(
    request, 'POST', '/auth/login', undefined,
    { username: 'admin', password: stack!.adminPassword },
  );
  const ok = (resp.status === 200 || resp.status === 201) && !!resp.body?.accessToken;
  record(ev, 'ADMIN 真实 API 登录', ok, { status: resp.status, url: resp.url });
  return resp.body.accessToken!;
}

async function browserLogin(page: Page, ev: Evidence): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('autoflow-lang', 'zh');
  });
  await page.goto(`${stack!.webUrl}/login`);
  await page.getByRole('textbox', { name: '用户名' }).fill('admin');
  await page.getByRole('textbox', { name: '密码' }).fill(stack!.adminPassword);
  await page.locator('form button[type="submit"]').click();
  await expect.poll(() => page.url(), { timeout: 30_000 }).not.toContain('/login');
  await expect.poll(
    async () => page.evaluate(() => localStorage.getItem('autoflow-auth')),
    { timeout: 30_000 },
  ).toBeTruthy();
  // 登录响应未带回 role 时先落 `/`，由 MainLayout 拉 /auth/profile 再写回 store。
  const readRole = async (): Promise<string> => {
    const raw = await page.evaluate(() => localStorage.getItem('autoflow-auth'));
    try {
      return String(JSON.parse(raw ?? '{}')?.state?.user?.role ?? '');
    } catch {
      return '';
    }
  };
  await expect.poll(readRole, { timeout: 30_000 }).toMatch(/^(admin|ADMIN)$/);
  const role = await readRole();
  const authRaw = await page.evaluate(() => localStorage.getItem('autoflow-auth'));
  record(ev, '浏览器真实登录 ADMIN', ['admin', 'ADMIN'].includes(role), {
    url: page.url(),
    role,
    hasToken: !!authRaw,
  });
}

function decorateUrl(base: string, section: string): string {
  return `${base}/workbench?view=cockpit&section=${section}`;
}

test.beforeAll(async () => {
  mkdir();
  try {
    stack = await startR10Stack({
      apiPort: process.env.ACF_R10_API_PORT ?? '3141',
      webPort: process.env.ACF_R10_WEB_PORT ?? '5197',
    });
  } catch (error) {
    bootError = error instanceof Error ? error.message : String(error);
    writeJson('stack-error.json', { at: new Date().toISOString(), error: bootError });
    throw error;
  }
  writeJson('stack.json', {
    at: new Date().toISOString(),
    apiUrl: stack.apiUrl,
    webUrl: stack.webUrl,
    database: stack.database,
    admin: 'admin',
    note: '独立真库 + docker Redis + 真 admin-api dist + vite preview 生产包 + Playwright Chromium',
  });
});

// eslint-disable-next-line no-empty-pattern -- Playwright hook 首参必须是对象解构
test.afterEach(async ({}, testInfo) => {
  for (const [key, ev] of evidences.entries()) {
    if (!key.includes(testInfo.title)) continue;
    ev.finishedAt = new Date().toISOString();
    writeJson(ev.file, ev);
  }
});

test.afterAll(async () => {
  try {
    await stack?.cleanup();
  } catch (error) {
    writeJson('stack-cleanup-error.json', {
      at: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error),
    });
  }
  writeJson('run-summary.json', {
    at: new Date().toISOString(),
    runTag: RUN_TAG,
    apiPort: process.env.ACF_R10_API_PORT ?? '3141',
    webPort: process.env.ACF_R10_WEB_PORT ?? '5197',
    bootError,
    stackBooted: !!stack,
    falseGreenMode: FALSE_GREEN_MODE,
  });
});

test('R10-1 /workbench?view=cockpit&section=decisions 真栈驾驶舱四面板与真实数据/空态', async ({
  page,
  request,
}, testInfo) => {
  const url = decorateUrl(stack!.webUrl, 'decisions');
  const ev = createEvidence('evidence-cockpit.json', testInfo.title, url);
  try {
    const token = await apiLogin(request, ev);
    const employeeName = `R10-cockpit-${RUN_TAG}`;
    const created = await apiCall<{ id?: string }>(
      request, 'POST', '/employees', token,
      { name: employeeName, title: 'L4 真栈驾驶舱验收工位' },
    );
    record(ev, '真 API 造组织树行', created.status === 201 && !!created.body?.id, {
      status: created.status,
      employeeId: created.body?.id,
      name: employeeName,
    });
    const employeeId = created.body!.id!;

    const decisions = await apiCall(request, 'GET', '/employee-decisions?status=proposed&page=1&pageSize=20', token);
    const decisionsTotal = totalOf(decisions.body);
    record(ev, '决策面板真 API 返回可信 total', decisions.status === 200 && decisionsTotal >= 0, {
      status: decisions.status,
      total: decisionsTotal,
      rows: rowsOf(decisions.body).length,
    });

    await browserLogin(page, ev);
    await page.goto(url);
    await expect(page.getByTestId('cockpit-forbidden')).toHaveCount(0);
    await expect(page.getByTestId('cockpit-refresh')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('cockpit-decisions')).toBeVisible({ timeout: 20_000 });

    for (const section of ['clones', 'decisions', 'work-items', 'org']) {
      await expect(page.getByTestId(`cockpit-section-${section}`)).toHaveCount(1);
    }
    record(ev, '四面板导航齐全', true, { sections: ['clones', 'decisions', 'work-items', 'org'] });

    const frame = page.getByTestId('cockpit-decisions-frame');
    await expect(frame).toBeVisible({ timeout: 20_000 });
    const rowCount = await page.getByTestId('cockpit-decision-question').count();
    if (decisionsTotal === 0) {
      await expect(frame.locator('.ant-empty').first()).toBeVisible({ timeout: 20_000 });
      record(ev, '决策面板真实空态与 API total=0 对齐', rowCount === 0, {
        apiTotal: decisionsTotal,
        domRows: rowCount,
        emptyClass: '.ant-empty',
      });
    } else {
      await expect(page.getByTestId('cockpit-decision-question').first()).toBeVisible();
      record(ev, '决策面板真实数据与 API 对齐', rowCount > 0 && rowCount <= 20, {
        apiTotal: decisionsTotal,
        domRows: rowCount,
      });
    }

    const globalRefreshHit = page.waitForRequest(
      (r) => r.method() === 'GET' && /\/api\/employee-decisions(?:[?#]|$)/.test(r.url()),
      { timeout: 20_000 },
    );
    await page.getByTestId('cockpit-refresh').click();
    const refreshRequest = await globalRefreshHit;
    record(ev, '全局刷新按钮触发真 API 请求', true, { url: refreshRequest.url() });

    await expect(page.getByTestId('cockpit-decision-refresh')).toBeVisible();
    const panelRefreshHit = page.waitForRequest(
      (r) => r.method() === 'GET' && /\/api\/employee-decisions(?:[?#]|$)/.test(r.url()),
      { timeout: 20_000 },
    );
    await page.getByTestId('cockpit-decision-refresh').click();
    await panelRefreshHit;
    record(ev, '决策面板刷新按钮存在且触发真请求', true, { testId: 'cockpit-decision-refresh' });

    await shot(page, ev, 'r10-01-cockpit-decisions');

    await page.getByTestId('cockpit-section-org').click();
    await expect(page).toHaveURL(/[?&]section=org(?:&|$)/, { timeout: 10_000 });
    await expect(page.getByTestId('cockpit-org-tree')).toBeVisible({ timeout: 20_000 });
    const orgNode = page.getByTestId('cockpit-org-node').filter({ hasText: employeeName });
    await expect(orgNode).toHaveCount(1, { timeout: 20_000 });
    const org = await apiCall<{ nodes?: Json[] }>(request, 'GET', '/employees/org-tree', token);
    const node = (org.body?.nodes ?? []).find((n) => n?.id === employeeId) as Json | undefined;
    record(ev, 'section 切换后组织面板显示真 API 造出的员工', org.status === 200 && !!node && node?.name === employeeName, {
      status: org.status,
      employeeId,
      employeeName,
      apiNodeFound: !!node,
      domNodeCount: await orgNode.count(),
      url: page.url(),
    });
    await shot(page, ev, 'r10-02-cockpit-org');
    ev.gaps.push('仅 Chromium；未启动 LLM/执行器；决策面板验证真 API 空态，组织面板用真 API 造行验证真实数据；无 page.route / mock。');
  } catch (error) {
    fail(ev, '用例执行', { error: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    ev.finishedAt = new Date().toISOString();
    writeJson(ev.file, ev);
  }
});

test('R10-2 /employee-quota-layers 真 UI PUT dailyRuns=2 后回显并 DELETE 清理', async ({
  page,
  request,
}, testInfo) => {
  const url = `${stack!.webUrl}/employee-quota-layers`;
  const ev = createEvidence('evidence-quota-layers.json', testInfo.title, url);
  let layerId: string | undefined;
  let userId: number | undefined;
  let deletedViaUi = false;

  try {
    if (TAUTOLOGY_PROBE) {
      // 反假绿：关键断言在下方被改成恒真；这里 fail-closed 强制该轮转红，绝不产出绿色报告。
      ev.gaps.push('ACF_R10_FALSE_GREEN=tautology：关键断言已恒真，守卫强制 RED；该模式仅用于反假绿，不得作为验收结果。');
      writeJson('anti-false-green.json', {
        at: new Date().toISOString(),
        mode: 'tautology',
        changedAssertion: 'API 回读 dailyRuns=2',
        changedTo: 'TAUTOLOGY_PROBE || actual === 2',
        expected: 'RED',
        observed: 'RED (fail-closed guard)',
        note: '恒真开关同时触发 fail-closed 守卫；Playwright 退出码必须为 1，禁止假绿。',
      });
      record(ev, '反假绿 fail-closed：恒真模式必须转红', false, { mode: FALSE_GREEN_MODE });
    }

    const token = await apiLogin(request, ev);
    const username = `r10_quota_${RUN_TAG}`.replace(/[^A-Za-z0-9_]/g, '_');
    const user = await apiCall<{ id?: number }>(
      request, 'POST', '/users', token,
      { username, email: `${username}@example.invalid`, password: 'Str0ng!Passw0rd', role: 'user' },
    );
    userId = Number(user.body?.id);
    record(ev, '真 API 造 user 层目标用户', user.status === 201 && Number.isInteger(userId) && userId > 0, {
      status: user.status,
      userId,
      username,
    });

    const before = await apiCall(request, 'GET', `/employee-quota-layers?scope=user&scopeId=${userId}`, token);
    record(ev, '起点该 user 无配额层', before.status === 200 && totalOf(before.body) === 0 && rowsOf(before.body).length === 0, {
      status: before.status,
      total: totalOf(before.body),
      rows: rowsOf(before.body).length,
    });

    await browserLogin(page, ev);
    await page.goto(url);
    await expect(page.getByTestId('employee-quota-layers-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('quota-filters')).toBeVisible();
    await expect(page.getByTestId('quota-refresh')).toBeVisible();
    await expect(page.getByTestId('quota-create')).toBeVisible();
    record(ev, '真实列表加载（页面/筛选/刷新/新建入口）', true, {
      url: page.url(),
      refreshTestId: 'quota-refresh',
      createTestId: 'quota-create',
    });

    await page.getByTestId('quota-create').click();
    const modal = page.getByRole('dialog').filter({ has: page.getByTestId('quota-form-save') });
    await expect(modal).toBeVisible({ timeout: 10_000 });
    await modal.getByTestId('quota-form-scopeId').fill(String(userId));
    await modal.getByTestId('quota-form-dailyRuns').fill('2');
    const putHit = page.waitForResponse(
      (r) => r.request().method() === 'PUT'
        && new RegExp(`/api/employee-quota-layers/user/${userId}(?:\\?|$)`).test(r.url())
        && r.status() >= 200 && r.status() < 300,
      { timeout: 20_000 },
    );
    await modal.getByTestId('quota-form-save').click();
    const putResp = await putHit;
    let putBody: Json = {};
    try {
      putBody = JSON.parse(await putResp.text());
    } catch {
      putBody = {};
    }
    layerId = String((putBody?.data ?? putBody)?.id ?? '');
    record(ev, 'UI 新建弹窗触发真 PUT', !!layerId, {
      status: putResp.status(),
      url: putResp.url(),
      layerId,
      sentDailyRuns: 2,
    });
    await expect(modal).toBeHidden({ timeout: 20_000 });

    const row = page.locator('.ant-table-tbody tr').filter({ hasText: String(userId) });
    await expect(row).toHaveCount(1, { timeout: 20_000 });
    const rowText = (await row.innerText()).replace(/\s+/g, ' ');
    record(ev, '列表回显 user 层 dailyRuns=2', rowText.includes(String(userId)) && /(^|\s)2(\s|$)/.test(rowText), {
      rowText: rowText.slice(0, 300),
      userId,
      expectDailyRuns: 2,
    });

    const after = await apiCall(request, 'GET', `/employee-quota-layers?scope=user&scopeId=${userId}`, token);
    const rows = rowsOf(after.body);
    const actualDailyRuns = Number(rows[0]?.rules?.dailyRuns ?? -1);
    record(ev, '真 API 回读 dailyRuns=2', TAUTOLOGY_PROBE || actualDailyRuns === 2, {
      status: after.status,
      total: totalOf(after.body),
      scope: rows[0]?.scope,
      scopeId: rows[0]?.scopeId,
      dailyRuns: actualDailyRuns,
      tautology: TAUTOLOGY_PROBE,
    });
    await shot(page, ev, 'r10-03-quota-saved');

    await expect(page.getByTestId(`quota-delete-${layerId}`)).toBeVisible({ timeout: 10_000 });
    const deleteHit = page.waitForResponse(
      (r) => r.request().method() === 'DELETE'
        && new RegExp(`/api/employee-quota-layers/user/${userId}(?:\\?|$)`).test(r.url())
        && r.status() >= 200 && r.status() < 300,
      { timeout: 20_000 },
    );
    await page.getByTestId(`quota-delete-${layerId}`).click();
    await page.locator('.ant-modal-confirm-btns button.ant-btn-primary').click();
    const delResp = await deleteHit;
    record(ev, 'UI DELETE + 二次确认触发真 DELETE', true, {
      status: delResp.status(),
      url: delResp.url(),
    });
    await expect(page.locator('.ant-table-tbody tr').filter({ hasText: String(userId) })).toHaveCount(0, { timeout: 20_000 });
    const final = await apiCall(request, 'GET', `/employee-quota-layers?scope=user&scopeId=${userId}`, token);
    record(ev, 'DELETE 后真 API 无残留', final.status === 200 && totalOf(final.body) === 0 && rowsOf(final.body).length === 0, {
      status: final.status,
      total: totalOf(final.body),
      rows: rowsOf(final.body).length,
    });
    deletedViaUi = true;
    await shot(page, ev, 'r10-04-quota-deleted');

    if (!TAUTOLOGY_PROBE) {
      writeJson('anti-false-green.json', {
        at: new Date().toISOString(),
        mode: 'green-baseline',
        note: '正常验收轮次；恒真反证需带 ACF_R10_FALSE_GREEN=tautology 单独运行，且必须 RED。',
      });
    }
    ev.gaps.push('仅 Chromium；user 层目标用户由真 API 创建；配额层写入/删除均经 UI 真点击；独立真库在 stack.cleanup 中整体回收。');
  } catch (error) {
    fail(ev, '用例执行', { error: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    if (layerId && !deletedViaUi && stack) {
      try {
        const token = await apiLogin(request, ev);
        const cleanup = await apiCall(
          request, 'DELETE', `/employee-quota-layers/user/${userId}`, token,
        );
        ev.gaps.push(`UI DELETE 未完成，兜底 API DELETE status=${cleanup.status}（不计入 UI 验收断言）`);
      } catch (error) {
        ev.gaps.push(`兜底 API DELETE 失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    ev.finishedAt = new Date().toISOString();
    writeJson(ev.file, ev);
  }
});
