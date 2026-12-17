/**
 * L3 · ClonesPanel 深链冷启动竞态真浏览器 L4 复验（修后绿 / 修前红同一条用例）。
 *
 * CI-SKIP: 需本机 PostgreSQL、docker Redis、真 Chromium 与 admin-api 生产构建，CI 无此真栈基建
 * review_by: 2027-01-31 — 复查口径：接入现有真栈 job 后摘除 CI-SKIP。
 *
 * 手工执行（cwd=apps/admin-web）：
 *   npx playwright test --config=e2e/playwright.r24-clone-deeplink-race.config.ts
 * 端口：默认 3261(api)/5317(web)，可用 ACF_R24_API_PORT / ACF_R24_WEB_PORT 覆盖；
 * 证据目录：ACF_R24_RUN_DIR（默认 /tmp/acf-r24-clone-deeplink-race）。
 * 写域：仅本 spec 与同目录 config；不修改生产代码、根级 playwright 配置或其它 e2e 文件。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page, type Route } from '@playwright/test';
import { startR10Stack } from './r10-stack.helper';

/**
 * 目标副作用：60cd0303c 之前 loadEmployees / loadClones 共用一个 useRaceGuard，
 * 深链冷启动时 clones 的 next() 把 employees 的 seq 顶成旧序号，后到的员工列表
 * 被 isLatest 丢弃 —— cockpit-clone-employee 下拉 options 为空。
 * 修后两个 guard 独立，同一条时序下 options 必须包含所造员工名。
 *
 * 确定性竞态：page.route 只挂起 GET /api/employees?page=1&pageSize=100，
 * 等真 /api/employees/<id>/clones 响应到达后再放行。**不 mock 响应**，只延迟真实请求。
 */
type Stack = Awaited<ReturnType<typeof startR10Stack>>;
type Json = Record<string, unknown>;
type Seed = {
  employeeId: string;
  employeeName: string;
  cloneId: string;
  userId: number;
};

const RUN_DIR = process.env.ACF_R24_RUN_DIR ?? '/tmp/acf-r24-clone-deeplink-race';
const API_PORT = process.env.ACF_R24_API_PORT ?? '3261';
const WEB_PORT = process.env.ACF_R24_WEB_PORT ?? '5317';
const RUN_TAG = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

let stack: Stack | undefined;
let seed: Seed | undefined;
let cleaned = false;

function writeJson(name: string, value: unknown): void {
  mkdirSync(RUN_DIR, { recursive: true });
  writeFileSync(join(RUN_DIR, name), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function cleanupStack(): Promise<void> {
  if (cleaned || !stack) return;
  cleaned = true;
  try {
    await stack.cleanup();
  } catch (error) {
    writeJson('stack-cleanup-error.json', {
      at: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function apiFetch<T = Json>(
  method: 'GET' | 'POST',
  path: string,
  token?: string,
  data?: Json,
): Promise<{ status: number; body: T; raw: Json }> {
  const response = await fetch(`${stack!.apiUrl}/api${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text().catch(() => '');
  let raw: Json;
  try {
    raw = text ? (JSON.parse(text) as Json) : {};
  } catch {
    raw = { parseError: text.slice(0, 300) };
  }
  return { status: response.status, body: (raw?.data ?? raw) as T, raw };
}

async function readRole(page: Page): Promise<string> {
  const raw = await page.evaluate(() => localStorage.getItem('autoflow-auth'));
  try {
    return String(JSON.parse(raw ?? '{}')?.state?.user?.role ?? '');
  } catch {
    return '';
  }
}

test.beforeAll(async () => {
  mkdirSync(RUN_DIR, { recursive: true });
  try {
    stack = await startR10Stack({ apiPort: API_PORT, webPort: WEB_PORT });
    const login = await apiFetch<{ accessToken?: string }>(
      'POST', '/auth/login', undefined,
      { username: 'admin', password: stack.adminPassword },
    );
    const token = login.body?.accessToken;
    if ((login.status !== 200 && login.status !== 201) || !token) {
      throw new Error(`真 API 登录失败 status=${login.status}`);
    }

    const employeeName = `R24 深链竞态-${RUN_TAG}`;
    const employee = await apiFetch<{ id?: string }>('POST', '/employees', token, {
      name: employeeName,
      title: '深链冷启动竞态验收工位',
    });
    const employeeId = employee.body?.id;
    if (employee.status !== 201 || !employeeId) {
      throw new Error(`造员工失败 status=${employee.status}`);
    }

    // 分身要求员工已发布：先建草稿版本再发布（与 r11 视口 spec 同源种子逻辑）。
    const draft = await apiFetch<{ id?: string }>(
      'POST', `/employees/${employeeId}/versions`, token, {},
    );
    const versionId = draft.body?.id;
    if ((draft.status !== 200 && draft.status !== 201) || !versionId) {
      throw new Error(`造草稿版本失败 status=${draft.status}`);
    }
    const published = await apiFetch(
      'POST', `/employees/${employeeId}/versions/${versionId}/publish`, token, {},
    );
    if (published.status !== 200 && published.status !== 201) {
      throw new Error(`发布版本失败 status=${published.status}`);
    }

    const username = `r24_clone_${RUN_TAG}`.replace(/[^A-Za-z0-9_]/g, '_');
    const user = await apiFetch<{ id?: number }>('POST', '/users', token, {
      username,
      email: `${username}@example.invalid`,
      password: 'Str0ng!Passw0rd',
      role: 'user',
    });
    const userId = Number(user.body?.id);
    if (user.status !== 201 || !Number.isInteger(userId) || userId <= 0) {
      throw new Error(`造用户失败 status=${user.status}`);
    }

    const clone = await apiFetch<{ id?: string }>(
      'POST', `/employees/${employeeId}/clones`, token, { userId },
    );
    const cloneId = clone.body?.id;
    if ((clone.status !== 200 && clone.status !== 201) || !cloneId) {
      throw new Error(`造分身失败 status=${clone.status} raw=${JSON.stringify(clone.raw).slice(0, 300)}`);
    }

    seed = { employeeId, employeeName, cloneId, userId };
    writeJson('seed.json', {
      at: new Date().toISOString(),
      ...seed,
      note: '真 API 预置 1 员工 + 1 已发布版本 + 1 用户 + 1 分身',
    });
  } catch (error) {
    writeJson('stack-or-seed-error.json', {
      at: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error),
    });
    await cleanupStack();
    throw error;
  }
});

test.afterAll(async () => {
  await cleanupStack();
  writeJson('run-summary.json', {
    at: new Date().toISOString(),
    runTag: RUN_TAG,
    apiPort: API_PORT,
    webPort: WEB_PORT,
    database: stack?.database ?? '',
    cleaned,
    seeded: !!seed,
  });
});

test('深链冷启动：clones 先返回时 cockpit-clone-employee 下拉仍有真实 option', async ({ page }, testInfo) => {
  const s = stack!;
  const current = seed!;
  const deepLink = `${s.webUrl}/workbench?view=cockpit&employeeId=${encodeURIComponent(current.employeeId)}`;
  const record: Json = {
    test: testInfo.title,
    startedAt: new Date().toISOString(),
    runTag: RUN_TAG,
    deepLink,
    apiUrl: s.apiUrl,
    webUrl: s.webUrl,
    database: s.database,
    race: {
      note: 'page.route 仅挂起/放行真实 GET /api/employees?page=1&pageSize=100；不 mock 响应、不改响应体',
    },
  };

  try {
    // ── 真实登录页登录（不是直接注入 token） ───────────────────────────
    await page.addInitScript(() => {
      localStorage.setItem('autoflow-lang', 'zh');
    });
    await page.goto(`${s.webUrl}/login`);
    await page.getByRole('textbox', { name: '用户名' }).fill('admin');
    await page.getByRole('textbox', { name: '密码' }).fill(s.adminPassword);
    await page.locator('form button[type="submit"]').click();
    await expect.poll(() => page.url(), { timeout: 30_000 }).not.toContain('/login');
    await expect.poll(
      () => page.evaluate(() => localStorage.getItem('autoflow-auth')),
      { timeout: 30_000 },
    ).toBeTruthy();
    await expect.poll(() => readRole(page), { timeout: 30_000 }).toMatch(/^(admin|ADMIN)$/);
    const role = await readRole(page);
    record.login = { url: page.url(), role };

    // ── 确定性竞态门：延迟放行，绝不改写响应 ───────────────────────────
    const held: { url: string; at: number }[] = [];
    const listResponses: { url: string; status: number; at: number }[] = [];
    let releaseGate: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
    let clonesResponseAt = 0;
    let employeesContinuedBeforeClones = 0;

    await page.route(
      (url) => url.pathname === '/api/employees' || url.pathname.startsWith('/api/employees/'),
      async (route: Route) => {
        const request = route.request();
        const url = new URL(request.url());
        const isEmployeesList = request.method() === 'GET'
          && url.pathname === '/api/employees'
          && url.searchParams.get('page') === '1'
          && url.searchParams.get('pageSize') === '100';
        if (!isEmployeesList) {
          await route.continue();
          return;
        }
        held.push({ url: request.url(), at: Date.now() });
        await gate;
        if (clonesResponseAt === 0) employeesContinuedBeforeClones += 1;
        // 不 mock 响应：只让真实请求晚一点继续，响应仍来自真 admin-api。
        await route.continue();
      },
    );

    page.on('response', (response) => {
      const url = new URL(response.url());
      if (url.pathname === `/api/employees/${encodeURIComponent(current.employeeId)}/clones`) {
        clonesResponseAt = Date.now();
      }
      if (url.pathname === '/api/employees' && response.request().method() === 'GET') {
        listResponses.push({ url: response.url(), status: response.status(), at: Date.now() });
      }
    });

    const clonesPath = `/api/employees/${encodeURIComponent(current.employeeId)}/clones`;
    const clonesResponsePromise = page.waitForResponse((response) =>
      response.request().method() === 'GET'
      && new URL(response.url()).pathname === clonesPath);
    await page.goto(deepLink);
    const clonesResponse = await clonesResponsePromise;
    expect(clonesResponse.status(), '真 API clones 响应必须 200').toBe(200);
    await expect.poll(() => held.length, { timeout: 20_000 }).toBeGreaterThan(0);

    const heldAtRelease = held.length;
    releaseGate!();
    const releasedAt = Date.now();
    const clonesBeforeRelease = clonesResponseAt > 0 && clonesResponseAt <= releasedAt;
    record.race = {
      ...(record.race as Json),
      held,
      heldAtRelease,
      clonesStatus: clonesResponse.status(),
      clonesResponseAt,
      releasedAt,
      employeesContinuedBeforeClones,
      clonesBeforeRelease,
    };
    expect(employeesContinuedBeforeClones, '员工列表响应不得早于 clones 响应放行').toBe(0);
    expect(clonesBeforeRelease, 'clones 必须先在真栈返回').toBe(true);

    // 真实的 employees 列表响应确实返回（修前/修后都返回；差别只在 guard 是否丢弃）。
    await expect.poll(
      () => listResponses.filter((item) => item.status === 200).length,
      { timeout: 20_000 },
    ).toBeGreaterThan(0);
    (record.race as Json).listResponses = listResponses;

    // ── 克隆面板加载成功（不是员工接口报错造成的空面板） ────────────────
    await expect(page.getByTestId('cockpit-clones-frame')).toBeVisible({ timeout: 20_000 });
    const cloneRows = page.locator('[data-testid="cockpit-clones-frame"] .ant-table-tbody tr.ant-table-row');
    await expect(cloneRows.first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('cockpit-clone-employee-error')).toHaveCount(0);
    record.panel = {
      cloneRows: await cloneRows.count(),
      firstRowText: (await cloneRows.first().innerText()).slice(0, 300),
      employeeErrorAlerts: await page.getByTestId('cockpit-clone-employee-error').count(),
    };

    // ── 核心副作用：打开下拉，断言 option 文本含所造员工名 ──────────────
    const employeeSelect = page.getByTestId('cockpit-clone-employee');
    await expect(employeeSelect).toBeVisible({ timeout: 20_000 });
    await employeeSelect.click();
    const matchingOption = page.locator('.ant-select-item-option').filter({ hasText: current.employeeName });
    await expect(matchingOption.first()).toBeVisible({ timeout: 20_000 });
    const options = await page.locator('.ant-select-item-option').allInnerTexts();
    expect(
      options.some((text) => text.includes(current.employeeName)),
      `下拉 option 必须含员工名 ${current.employeeName}；实际=${JSON.stringify(options)}`,
    ).toBe(true);
    record.options = { employeeName: current.employeeName, texts: options };
    // 员工列表进入 state 后，台账员工列也从短 id 变成真名（附加副作用）。
    await expect(page.getByTestId('cockpit-clones-frame')).toContainText(current.employeeName, { timeout: 20_000 });

    const screenshot = join(RUN_DIR, `ok-${RUN_TAG}.png`);
    await page.screenshot({ path: screenshot, fullPage: true });
    record.screenshot = screenshot;
    record.status = 'PASS';
  } catch (error) {
    record.status = 'FAIL';
    record.error = error instanceof Error ? error.message : String(error);
    const screenshot = join(RUN_DIR, `fail-${RUN_TAG}.png`);
    await page.screenshot({ path: screenshot, fullPage: true }).catch(() => undefined);
    record.screenshot = screenshot;
    throw error;
  } finally {
    record.finishedAt = new Date().toISOString();
    writeJson('evidence.json', record);
  }
});
