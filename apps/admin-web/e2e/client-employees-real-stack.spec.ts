/**
 * R362 客户端员工 C2。真 Chromium / Electron + admin-api dist + PG / Redis。
 * CI-SKIP: 本地套件需要可创建测试库的 PostgreSQL、Docker、Chromium 和桌面构建产物。
 * 运行：构建当前 admin-api 和 executor-desktop，然后 cd apps/admin-web &&
 * npx playwright test -c scripts/playwright.client-employees.config.ts
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test, type APIRequestContext, type ElectronApplication, type Page } from '@playwright/test';
import { apiPath, clientDatabaseRows, responseData, type Fixtures, type NodeFixture } from '../scripts/playwright.client-employees.setup';

const desktopDir = fileURLToPath(new URL('../../executor-desktop/', import.meta.url));
const desktopRequire = createRequire(join(desktopDir, 'package.json'));
const firstPrompt = '请整理本次验收的会话记录';
interface EmployeeHistory { data: { sessionId: string; threadId: string; title: string }[]; total: number }
interface StartedSession { sessionId: string; threadId: string; kind: string }

function dbRows<T>(query: string, params?: unknown[]) {
  return clientDatabaseRows<T>(fixtures.database, query, params);
}

async function loginThroughUi(page: Page, username: string, password: string) {
  await page.waitForURL(/\/login(?:\?|$)/);
  await page.locator('input[autocomplete="username"]').fill(username);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.locator('form button[type="submit"]').click();
}

function employeeHash(employeeId: string) {
  return `/workbench#workbench?employeeId=${employeeId}`;
}

async function selectEmployee(page: Page) {
  const name = fixtures.employee.name;
  const railToggle = page.getByTestId('workbench-rail-toggle');
  if (await railToggle.isVisible()) await railToggle.click();
  await page.getByTestId('workbench-rail-employee').filter({ hasText: name }).click();
  const close = page.locator('#wb-ux-rail-drawer .cxwb-drawer-close');
  if (await close.isVisible()) await close.click();
  await expect(page.getByTestId('workbench-employee-chip')).toContainText(name);
}

function monitorPage(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

async function closeElectron(app: ElectronApplication) {
  const child = app.process();
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<true>((resolve) => child.once('exit', () => resolve(true)));
  // Close workbench streams before waiting for Playwright's graceful app shutdown.
  const closing = app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
  }).catch(() => undefined).then(() => app.close());
  const closed = await Promise.race([
    Promise.all([closing, exited]).then(() => true, () => false),
    delay(10_000, false, { ref: false }),
  ]);
  if (closed) return;

  test.info().annotations.push({ type: 'electron-teardown', description: 'Graceful close did not finish. Stopped the test Electron process.' });
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  expect(await Promise.race([exited, delay(5_000, false, { ref: false })]), 'test Electron process exited').toBe(true);
}

async function readHistory(request: APIRequestContext, user: Fixtures['owner']) {
  return responseData<EmployeeHistory>(await request.get(apiPath(fixtures, `/employee-desk/${fixtures.employee.id}/sessions`), {
    headers: user.headers,
  }), 200);
}

let fixtures: Fixtures;

test.beforeAll(async () => {
  const path = process.env.ACF_C2_FIXTURE_PATH;
  if (!path) throw new Error('Run using playwright.client-employees.config.ts.');
  fixtures = JSON.parse(await readFile(path, 'utf8')) as Fixtures;
});

test('真实设备清单按身份读取，隐藏指纹前段并排除共享节点', async ({ page, browser, request }) => {
  const { owner, other, admin, ownerNode, otherNode, sharedNode, userPassword, adminPassword } = fixtures;
  expect(await dbRows('SELECT "name" FROM migrations WHERE "timestamp" = $1', ['1790000000228']))
    .toEqual([{ name: 'WidenNodeAssetOwnership1790000000228' }]);
  expect(await dbRows(`
    SELECT character_maximum_length FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'node' AND column_name = 'asset_ownership'
  `)).toEqual([{ character_maximum_length: 32 }]);
  const mine = apiPath(fixtures, '/nodes/mine');
  const nodes = apiPath(fixtures, '/nodes');
  const ownerMine = await responseData<NodeFixture[]>(await request.get(mine, { headers: owner.headers }), 200);
  const otherMine = await responseData<NodeFixture[]>(await request.get(mine, { headers: other.headers }), 200);
  const all = await responseData<NodeFixture[]>(await request.get(nodes, { headers: admin }), 200);
  expect(ownerMine.map((row) => row.id).sort()).toEqual([ownerNode.id, sharedNode.id].sort());
  expect(otherMine.map((row) => row.id)).toEqual([otherNode.id]);
  expect(all.map((row) => row.id).sort()).toEqual([ownerNode.id, otherNode.id, sharedNode.id].sort());
  expect(all.find((row) => row.id === sharedNode.id)?.assetOwnership).toBe('shared_workstation');
  expect((await request.get(nodes, { headers: owner.headers })).status()).toBe(403);

  const errors = monitorPage(page);
  await page.goto('/login');
  await loginThroughUi(page, owner.username, userPassword);
  await expect(page).toHaveURL(/\/workbench$/);
  await page.getByRole('menuitem', { name: /客户端员工$/ }).click();
  await expect(page).toHaveURL(/\/client-employees$/);
  const list = page.getByTestId('client-employees-page');
  await expect(list.getByTestId('client-employee-device')).toHaveCount(1);
  await expect(list.getByTestId('client-employee-device')).toContainText(owner.username);
  await expect(list.getByTestId('client-employee-device')).toContainText(ownerNode.deviceFingerprint.slice(-8));
  await expect(list.getByTestId('client-employee-device')).toContainText('2.7.1');
  expect(await list.innerHTML()).not.toContain(ownerNode.deviceFingerprint);
  await expect(list).not.toContainText(otherNode.deviceFingerprint.slice(-8));
  await expect(list).not.toContainText(sharedNode.deviceFingerprint.slice(-8));
  await page.screenshot({ path: test.info().outputPath('my-devices.png') });

  const workbench = list.getByRole('link', { name: '打开工作台' });
  await expect(workbench).toHaveAttribute('href', '/workbench');
  await workbench.click();
  await expect(page.getByTestId('workbench-shell')).toBeVisible();
  expect(errors).toEqual([]);

  const context = await browser.newContext({ baseURL: new URL(page.url()).origin, locale: 'zh-CN', viewport: { width: 390, height: 844 } });
  try {
    const adminPage = await context.newPage();
    const adminErrors = monitorPage(adminPage);
    await adminPage.goto('/login');
    await loginThroughUi(adminPage, 'admin', adminPassword);
    await expect(adminPage).toHaveURL(/\/workbench$/);
    await adminPage.goto('/client-employees');
    const adminList = adminPage.getByTestId('client-employees-page');
    const rows = adminList.getByTestId('client-employee-device');
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: ownerNode.deviceFingerprint.slice(-8) })).toContainText('在线');
    await expect(rows.filter({ hasText: otherNode.deviceFingerprint.slice(-8) })).toContainText('不可派发');
    const html = await adminList.innerHTML();
    for (const node of [ownerNode, otherNode, sharedNode]) expect(html).not.toContain(node.deviceFingerprint);
    await expect(adminList).not.toContainText(sharedNode.deviceFingerprint.slice(-8));
    expect(adminErrors).toEqual([]);
    await adminPage.screenshot({ path: test.info().outputPath('admin-devices-narrow.png') });
  } finally {
    await context.close();
  }
});

test('登录回跳、刷新、提交和另一浏览器视图共用真实员工会话，未授权零落库', async ({ page, browser, request }) => {
  const { owner, other, employee, userPassword } = fixtures;
  const errors = monitorPage(page);
  const sessionPath = `/employee-desk/${employee.id}/sessions`;
  expect((await readHistory(request, owner)).total).toBe(0);
  await page.goto(employeeHash(employee.id));
  await loginThroughUi(page, owner.username, userPassword);
  await expect(page).toHaveURL(employeeHash(employee.id));
  await expect(page.getByTestId('workbench-employee-chip')).toContainText(employee.name);

  await page.goto('/workbench');
  await selectEmployee(page);
  await expect(page).toHaveURL(employeeHash(employee.id));
  await page.reload();
  await expect(page).toHaveURL(employeeHash(employee.id));
  await expect(page.getByTestId('workbench-employee-chip')).toContainText(employee.name);
  await page.screenshot({ path: test.info().outputPath('employee-link-after-reload.png') });

  const composer = page.getByTestId('workbench-composer-input');
  const unsent = '保留这条未发送的员工草稿';
  await composer.fill(unsent);
  const workbenchNav = page.getByRole('navigation', { name: '主导航' })
    .getByRole('menuitem', { name: /(?:^|\s)工作台$/ });
  await workbenchNav.click();
  const discard = page.getByRole('dialog', { name: '丢弃未发送的草稿并切换会话？' });
  await expect(discard).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('employee-draft-leave-confirmation.png') });
  await discard.getByRole('button', { name: '继续编辑' }).click();
  await expect(discard).toBeHidden();
  await expect(page).toHaveURL(employeeHash(employee.id));
  await expect(composer).toHaveValue(unsent);

  await composer.fill(firstPrompt);
  const posted = page.waitForResponse((response) => response.request().method() === 'POST'
    && new URL(response.url()).pathname === `/api${sessionPath}`);
  await page.getByTestId('workbench-send').click();
  const started = await responseData<StartedSession>(await posted, 201);
  expect(started.kind).toBe('employee_chat');
  await expect(page.getByTestId('workbench-center-timeline')).toBeVisible();

  const written = await dbRows(`
    SELECT s.id, s.kind, s."createdBy", t.id AS "threadId", t.employee_id AS "employeeId",
           t.employee_version_id AS "versionId", t.user_id AS "userId", p.seq, p.content
      FROM agent_sessions s JOIN agent_thread t ON t.session_id = s.id
      JOIN agent_steps p ON p."sessionId" = s.id AND p.role = 'user'
     WHERE s.id = $1
  `, [started.sessionId]);
  expect(written).toEqual([{
    id: started.sessionId, kind: 'employee_chat', createdBy: `user:${owner.id}`, threadId: started.threadId,
    employeeId: employee.id, versionId: employee.versionId, userId: owner.id, seq: 1,
    content: `[user:${owner.id}] ${firstPrompt}`,
  }]);
  const history = await readHistory(request, owner);
  expect(history.total).toBe(1);
  expect(history.data).toEqual([expect.objectContaining({ sessionId: started.sessionId, threadId: started.threadId })]);

  const secondTab = await page.context().newPage();
  const secondErrors = monitorPage(secondTab);
  // Same-origin tabs retain the last session ID. Verify that reselecting the
  // loaded session preserves its existing timeline and live subscription.
  const detailRead = secondTab.waitForResponse((response) => response.request().method() === 'GET'
    && new URL(response.url()).pathname === `/api/workbench/sessions/${started.sessionId}`);
  await secondTab.goto(employeeHash(employee.id));
  await expect(secondTab.getByTestId('workbench-employee-chip')).toContainText(employee.name);
  const browserHistory = secondTab.getByTestId('workbench-employee-history-row');
  await expect(browserHistory).toHaveCount(1);
  await expect(browserHistory).toContainText(firstPrompt);
  const { steps } = await responseData<{ steps: { role: string; content: string }[] }>(await detailRead, 200);
  expect(steps).toContainEqual(expect.objectContaining({ role: 'user', content: expect.stringContaining(firstPrompt) }));
  await browserHistory.click();
  await expect.poll(() => new URL(secondTab.url()).searchParams.get('session')).toBe(started.sessionId);
  await expect(secondTab.getByTestId('workbench-center-timeline')).toContainText(firstPrompt);
  expect(errors).toEqual([]);
  expect(secondErrors).toEqual([]);
  await secondTab.close();

  const otherContext = await browser.newContext({ baseURL: new URL(page.url()).origin, locale: 'zh-CN' });
  try {
    const otherPage = await otherContext.newPage();
    await otherPage.goto(employeeHash(employee.id));
    await loginThroughUi(otherPage, other.username, userPassword);
    await expect(otherPage.getByText('员工不存在或无权限', { exact: true })).toBeVisible();
    await expect(otherPage.getByTestId('workbench-rail-employee').filter({ hasText: employee.name })).toHaveCount(0);
    await expect(otherPage.getByTestId('workbench-employee-chip')).toHaveCount(0);
    const denied = await request.post(apiPath(fixtures, sessionPath), { headers: other.headers, data: { prompt: firstPrompt } });
    expect(denied.status()).toBe(403);
    expect((await denied.json()).errorCode).toBe('EMPLOYEE_GRANT_MISSING');
    expect((await readHistory(request, other)).total).toBe(0);
    expect(await dbRows(`SELECT id FROM agent_sessions WHERE "createdBy" = $1`, [`user:${other.id}`])).toEqual([]);
    expect(await dbRows(`SELECT id FROM agent_thread WHERE user_id = $1`, [other.id])).toEqual([]);
  } finally {
    await otherContext.close();
  }
});

test('Electron 工作台刷新后恢复员工，浏览器可读取桌面发起的会话', async ({ baseURL, page, request }) => {
  test.setTimeout(90_000);
  const { desktopUser, userPassword, employee } = fixtures;
  const desktopPrompt = '请记录桌面客户端的本次会话';
  expect((await readHistory(request, desktopUser)).total).toBe(0);
  const userData = await mkdtemp(join(tmpdir(), 'acf-c2-electron-'));
  try {
    await writeFile(join(userData, 'config.json'), JSON.stringify({ configured: false, adminApiUrl: baseURL }));
    const app = await electron.launch({
      executablePath: desktopRequire('electron') as string,
      args: ['--lang=zh-CN', join(desktopDir, 'dist/main/index.js')],
      env: { ...process.env, ELECTRON_USER_DATA_DIR: userData },
    });
    try {
      const main = await app.firstWindow();
      await main.locator('#status-tab').click();
      const entry = main.getByRole('region', { name: /^(执行器状态|Executor Status)$/ })
        .getByRole('button', { name: /^(中台工作台|Central Workbench)$/ });
      await expect(entry).toBeEnabled();
      const [workbench] = await Promise.all([app.waitForEvent('window'), entry.click()]);
      const errors = monitorPage(workbench);
      await loginThroughUi(workbench, desktopUser.username, userPassword);
      await expect(workbench).toHaveURL(/\/workbench$/);
      await selectEmployee(workbench);
      await expect(workbench).toHaveURL(`${baseURL}${employeeHash(employee.id)}`);
      await workbench.reload();
      await expect(workbench).toHaveURL(`${baseURL}${employeeHash(employee.id)}`);
      await expect(workbench.getByTestId('workbench-employee-chip')).toContainText(employee.name);
      await workbench.screenshot({ path: test.info().outputPath('electron-employee-after-reload.png') });
      await workbench.getByTestId('workbench-composer-input').fill(desktopPrompt);
      const sending = workbench.waitForResponse((response) => response.request().method() === 'POST'
        && new URL(response.url()).pathname === `/api/employee-desk/${employee.id}/sessions`);
      await workbench.getByTestId('workbench-send').click();
      const started = await responseData<StartedSession>(await sending, 201);
      expect(started.kind).toBe('employee_chat');
      expect((await readHistory(request, desktopUser)).data).toEqual([expect.objectContaining({
        sessionId: started.sessionId, threadId: started.threadId,
      })]);
      expect(errors).toEqual([]);

      const browserErrors = monitorPage(page);
      await page.goto(employeeHash(employee.id));
      await loginThroughUi(page, desktopUser.username, userPassword);
      const row = page.getByTestId('workbench-employee-history-row').filter({ hasText: desktopPrompt });
      await expect(row).toBeVisible();
      await row.click();
      await expect.poll(() => new URL(page.url()).searchParams.get('session')).toBe(started.sessionId);
      await expect(page.getByTestId('workbench-center-timeline')).toContainText(desktopPrompt);
      expect(browserErrors).toEqual([]);
      await page.screenshot({ path: test.info().outputPath('browser-reopened-desktop-session.png') });
    } finally {
      await closeElectron(app);
    }
  } finally {
    await rm(userData, { recursive: true, force: true });
  }
});
