// 真实浏览器验收：Chromium(system Chrome) headless，走 vite dev server :5176 -> admin-api :3105
// 输出：docs/audit/assets/*.png + /tmp/acf-verify/browser-result.json
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require_ = createRequire('/Users/zou/project/AutoCodeFlow/apps/admin-web/package.json');
const { chromium } = require_('playwright');
const dotenv = require_('dotenv');

import fs0 from 'node:fs';
fs0.mkdirSync('/tmp/acf-verify', { recursive: true });
const ROOT = '/Users/zou/project/AutoCodeFlow';
const ASSETS = path.join(ROOT, 'docs/audit/assets');
fs.mkdirSync(ASSETS, { recursive: true });
const env = dotenv.parse(fs.readFileSync(path.join(ROOT, 'apps/admin-api/.env')));
const ADMIN_USER = 'admin';
const ADMIN_PASS = env.INITIAL_ADMIN_PASSWORD;
const BASE = 'http://localhost:5176';

const result = { base: BASE, startedAt: new Date().toISOString(), steps: [], consoleErrors: [], pageErrors: [], failedRequests: [], screenshots: [] };
function ok(name, pass, detail) {
  result.steps.push({ name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + JSON.stringify(detail) : ''}`);
}
const shot = async (page, name) => {
  const p = path.join(ASSETS, name);
  await page.screenshot({ path: p, fullPage: true });
  result.screenshots.push(path.relative(ROOT, p));
  console.log('SHOT', path.relative(ROOT, p));
  return p;
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') result.consoleErrors.push(m.text().slice(0, 300)); });
page.on('pageerror', (e) => result.pageErrors.push(String(e).slice(0, 300)));
page.on('requestfailed', (r) => result.failedRequests.push(`${r.method()} ${r.url()} :: ${r.failure()?.errorText}`));

try {
  // ① 登录页可达
  const resp = await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('input[autocomplete="username"]', { timeout: 20000 });
  const title = await page.title();
  const urlAfterLoad = page.url();
  ok('登录页可达且渲染登录表单', resp?.status() === 200 && urlAfterLoad.endsWith('/login'), { http: resp?.status(), url: urlAfterLoad, title });
  ok('登录表单含用户名/密码/提交按钮', await page.locator('input[autocomplete="username"]').isVisible() && await page.locator('input[autocomplete="current-password"]').isVisible() && await page.locator('button[type="submit"]').isVisible());
  await shot(page, 'mac-fullstack-login-2026-12-03.png');

  // ② 错误口令 → 页内错误可见（证明登录不是前端假放行）
  await page.fill('input[autocomplete="username"]', ADMIN_USER);
  await page.fill('input[autocomplete="current-password"]', 'wrong-password-for-acceptance-123!');
  await page.click('button[type="submit"]');
  const alert = page.locator('[role="alert"]');
  await alert.first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
  const alertText = (await alert.first().textContent().catch(() => '')) ?? '';
  ok('错误口令在页面显示错误提示且仍在 /login', alertText.length > 0 && page.url().endsWith('/login'), { alert: alertText.slice(0, 80), url: page.url() });

  // ③ 真实登录
  await page.fill('input[autocomplete="username"]', ADMIN_USER);
  await page.fill('input[autocomplete="current-password"]', ADMIN_PASS);
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/auth/login') && r.request().method() === 'POST', { timeout: 20000 }).catch(() => null),
    page.click('button[type="submit"]'),
  ]);
  // 登录后：RoleHomeRedirect 拉 /auth/profile 再落 /workbench
  await page.waitForURL((u) => !u.pathname.endsWith('/login'), { timeout: 25000 }).catch(() => {});
  ok('登录后离开 /login（真实跳转）', !page.url().endsWith('/login'), { url: page.url() });

  // ④ token 已落到 localStorage（真实会话状态）
  const authRaw = await page.evaluate(() => localStorage.getItem('autoflow-auth'));
  let accessTokenLen = 0;
  try { accessTokenLen = JSON.parse(authRaw)?.state?.token?.length ?? JSON.parse(authRaw)?.state?.accessToken?.length ?? 0; } catch {}
  ok('localStorage(autoflow-auth) 存有 accessToken', accessTokenLen > 20, { tokenLen: accessTokenLen });

  // ⑤ 工作台真实渲染
  await page.waitForSelector('[data-testid="workbench-page"]', { timeout: 25000 });
  const wbVisible = await page.locator('[data-testid="workbench-page"]').isVisible();
  const wbBody = (await page.locator('body').innerText()).slice(0, 2000);
  const wbHasHeading = /工作台|Workbench|发起任务|把目标交给/.test(wbBody);
  ok('工作台页面真实渲染（workbench-page 可见 + 中文内容）', wbVisible && wbHasHeading, { url: page.url(), hasHeading: wbHasHeading, textSample: wbBody.replace(/\s+/g, ' ').slice(0, 160) });
  await shot(page, 'mac-fullstack-workbench-2026-12-03.png');

  // ⑥ 刷新后会话保持（不是一次性内存态）
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="workbench-page"]', { timeout: 25000 });
  ok('刷新后仍停留工作台（会话持久化）', !page.url().endsWith('/login') && (await page.locator('[data-testid="workbench-page"]').isVisible()), { url: page.url() });

  // ⑦ 任务列表可达且真实渲染
  await page.goto(`${BASE}/tasks`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => {});
  const tasksUrl = page.url();
  const tasksBody = (await page.locator('body').innerText()).slice(0, 3000);
  const hasTasksHeading = /任务/.test(tasksBody);
  const hasTable = (await page.locator('.ant-table, table').count()) > 0;
  const hasEmpty = /暂无|没有|空|No data/.test(tasksBody);
  const noError = !/403|404|无权限|出错了|页面不存在/.test(tasksBody);
  ok('任务列表页面可达且渲染（标题/表格或空态，无错误页）', !tasksUrl.endsWith('/login') && hasTasksHeading && (hasTable || hasEmpty) && noError, {
    url: tasksUrl, hasTable, hasEmpty, textSample: tasksBody.replace(/\s+/g, ' ').slice(0, 200),
  });
  await shot(page, 'mac-fullstack-tasks-2026-12-03.png');

  // ⑧ 控制台无致命错误
  const fatalConsole = result.consoleErrors.filter((t) => /Uncaught|TypeError|ReferenceError|Failed to fetch/i.test(t));
  ok('浏览器控制台无未捕获异常', fatalConsole.length === 0 && result.pageErrors.length === 0, { consoleErrors: result.consoleErrors.length, pageErrors: result.pageErrors.length });
} catch (e) {
  ok('浏览器流程未抛异常', false, { error: String(e).slice(0, 400) });
  try { await shot(page, 'mac-fullstack-failure-2026-12-03.png'); } catch {}
} finally {
  result.finishedAt = new Date().toISOString();
  result.passed = result.steps.every((s) => s.pass);
  fs.writeFileSync('/tmp/acf-verify/browser-result.json', JSON.stringify(result, null, 2));
  await browser.close();
  const failed = result.steps.filter((s) => !s.pass);
  console.log(`\n${result.steps.length - failed.length}/${result.steps.length} passed`);
  process.exit(failed.length ? 1 : 0);
}
