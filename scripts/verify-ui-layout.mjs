/**
 * 在已安装两端依赖和 Playwright Chromium 的仓库根目录运行：
 *   npm --prefix apps/admin-web run build
 *   npm --prefix apps/executor-desktop run build:renderer
 *   node scripts/verify-ui-layout.mjs
 * 可用 UI_WEB_DIST、UI_DESKTOP_DIST 指向其他构建目录。无须启动服务。
 * 这是离线浏览器布局回归：真实构建 + 夹具接口 / 模拟桌面桥，不验证后端、原生窗口或真实发送。
 * 截图和测量值写入 artifacts/verification/ui-layout-check/，可用 UI_LAYOUT_OUT 覆盖。任一场景失败会返回非零。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve, sep } from 'node:path';
import { apiHandler, USER } from '../apps/admin-web/scripts/ux-walkthrough.mjs';
import { activeSession } from './ui-active-session.mjs';

const root = resolve(import.meta.dirname, '..');
const desktop = join(root, 'apps/executor-desktop');
const { chromium, expect } = createRequire(join(root, 'apps/admin-web/package.json'))('@playwright/test');
const { buildSync } = createRequire(join(desktop, 'package.json'))('esbuild');
const webDist = resolve(process.env.UI_WEB_DIST || join(root, 'apps/admin-web/dist'));
const desktopDist = resolve(process.env.UI_DESKTOP_DIST || join(desktop, 'dist/renderer'));
const out = resolve(process.env.UI_LAYOUT_OUT || join(root, 'artifacts/verification/ui-layout-check'));
const origin = 'https://layout.invalid';
for (const dir of [webDist, desktopDist]) assert(existsSync(join(dir, 'index.html')), `缺少构建：${dir}`);
mkdirSync(out, { recursive: true });

const bridge = buildSync({
  entryPoints: [join(desktop, 'src/renderer/dev-mock-api.ts')],
  bundle: true, write: false, globalName: 'mockBridge', platform: 'browser', format: 'iife',
  define: { 'import.meta.env.DEV': 'false' },
}).outputFiles[0].text;

function initDesktop(mockBridge, theme) {
  mockBridge.installDevMockElectronApi();
  const api = window.electronAPI;
  const getConfig = api.getConfig;
  api.bootTheme = theme;
  api.getConfig = async (...args) => ({ ...await getConfig(...args), theme, uiLanguage: 'zh' });
  api.listSessions = api.searchSessions = async () => ({ ok: true, data: [] });
}

const empty = { items: [], total: 0, page: 1, pageSize: 20 };
const fixtures = new Map([
  ['/api/user-notifications/unread-count', { count: 0 }], ['/api/agent/kill-switch/active', { active: false }],
  ['/api/runtime-ops/banners/active', []], ['/api/saved-views', empty], ['/api/employee-desk', empty],
  ['/api/employee-goals', empty], ['/api/ai-defaults/me/workbench-prefs', {}],
  ['/api/agent/session-auto-resume/candidates', empty],
]);

async function mount(ctx, dist, theme) {
  await ctx.routeWebSocket('**/*', socket => socket.close());
  await ctx.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (dist === webDist && url.pathname.startsWith('/api/')) {
      if (req.method() === 'GET' && fixtures.has(url.pathname)) return route.fulfill({ json: fixtures.get(url.pathname) });
      return apiHandler(route);
    }
    const file = resolve(dist, req.resourceType() === 'document' ? 'index.html' : `.${url.pathname}`);
    return file.startsWith(dist + sep) && existsSync(file) ? route.fulfill({ path: file }) : route.abort();
  });
  if (dist === desktopDist) {
    await ctx.addInitScript({ content: `${bridge}\n;(${initDesktop})(mockBridge, ${JSON.stringify(theme)})` });
  } else {
    await ctx.addInitScript(({ user, mode }) => {
      localStorage.setItem('autoflow-lang', 'zh');
      localStorage.setItem('autoflow-theme', JSON.stringify({ state: { mode }, version: 0 }));
      localStorage.setItem('autoflow-auth', JSON.stringify({ state: { user, token: 'offline', refreshToken: 'offline' }, version: 0 }));
    }, { user: USER, mode: theme });
  }
}

// 判断控件中心是否真能点到本身，不能让自动滚动或强制点击掩盖遮挡。
function measure(el) {
  const { x, y, width, height, right, bottom } = el.getBoundingClientRect();
  const hit = el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  return { x, y, width, height, hit, inside: x >= -1 && y >= -1 && right <= innerWidth + 1 && bottom <= innerHeight + 1 };
}

async function composer(page, metrics, isDesktop) {
  const input = page.getByTestId(isDesktop ? 'wb-start-input' : 'workbench-composer-input');
  const send = page.getByTestId(isDesktop ? 'wb-start-submit' : 'workbench-send');
  await input.fill('请核对本周的发布任务并检查所有异常记录。'.repeat(12));
  await expect(send).toBeEnabled();
  await expect(input).toBeFocused();
  metrics.input = await input.evaluate(measure);
  metrics.send = await send.evaluate(measure);
  assert(metrics.input.hit && metrics.input.width > 100, '输入框被遮挡或过窄');
  assert(metrics.send.inside && metrics.send.hit, '输入长文后发送按钮超出窗口或被遮挡');
  const minTarget = page.viewportSize().width < 600 ? 32 : 28;
  assert(Math.min(metrics.send.width, metrics.send.height) >= minTarget, '发送按钮的点击区域过小');
}

async function records(page, metrics) {
  const first = page.locator('[data-testid="executions-mobile-card"], tr[data-row-key]').first();
  await expect(first).toBeVisible();
  metrics.first = await first.evaluate(measure);
  metrics.measureRows = await page.locator('.ant-table-measure-row').evaluateAll(rows => rows.map(r => r.getBoundingClientRect().height));
  assert(metrics.first.y + 48 <= page.viewportSize().height, '第一屏看不到首条记录的主要信息');
  assert(metrics.measureRows.every(h => h <= 1), '表头下方有占据实际高度的测量行');
}

async function executor(page, metrics) {
  const values = page.getByTestId('executor-summary-head').locator('.cx-res-summary-value');
  await expect(values.first()).toContainText('http://');
  metrics.values = await values.evaluateAll(nodes => nodes.slice(0, 2).map(el => {
    // 文字可能突破栅格项的边界，因此量文本而非仅量外框。
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().toJSON();
  }));
  const [address, heartbeat] = metrics.values;
  assert(address.width && heartbeat?.width, '地址或心跳未渲染');
  assert(address.right <= heartbeat.left + 1 || address.bottom <= heartbeat.top + 1, '地址和心跳文字重叠');
}

async function settings(page, metrics) {
  const nav = page.locator('#settings-nav');
  const search = nav.locator('input').first();
  await search.fill('a');
  const options = nav.getByRole('option');
  await expect(options.nth(1)).toBeVisible();
  await search.press('ArrowUp');
  await expect(options.last()).toHaveAttribute('aria-selected', 'true');
  await expect(options.last()).toBeInViewport({ ratio: 0.95 });
  metrics.optionCount = await options.count();
  metrics.lastOption = await options.last().evaluate(measure);
  assert(metrics.lastOption.hit, '键盘选中的最后一项不可见');
  await search.press('Escape');
  await expect(nav.getByRole('listbox')).toBeHidden();
  await search.fill('监听端口');
  await expect(options.first()).toContainText('监听端口');
  await search.press('Enter');
  const target = page.locator('[data-cfgx-field="executorPort"]');
  await expect(target).toBeInViewport({ ratio: 0.9 });
  await expect.poll(() => target.evaluate(el => el.contains(document.activeElement))).toBe(true);
  metrics.target = await target.evaluate(measure);
}

const browser = await chromium.launch();
const report = { chromium: browser.version(), webDist, desktopDist, cases: [] };
async function check(name, path, probe, [width, height, theme], scenario) {
  const isDesktop = path.startsWith('#');
  const ctx = await browser.newContext({
    viewport: { width, height }, hasTouch: width < 600, locale: 'zh-CN', colorScheme: theme,
    offline: true, serviceWorkers: 'block', reducedMotion: 'reduce',
  });
  const screenshot = `${name}-${width}x${height}-${theme}.png`;
  const result = { screenshot, errors: [], metrics: {} };
  report.cases.push(result);
  const page = await ctx.newPage();
  page.setDefaultTimeout(7000);
  page.on('pageerror', e => result.errors.push(e.message));
  page.on('response', r => {
    if (r.status() >= 400 && !scenario?.injectedFailure(r)) result.errors.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  try {
    await mount(ctx, isDesktop ? desktopDist : webDist, theme);
    if (scenario) await scenario.mount(page, origin);
    await page.goto(origin + (isDesktop ? '/index.html' : '') + path, { waitUntil: scenario ? 'load' : 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    await probe(page, result.metrics, isDesktop);
  } catch (e) {
    result.errors.push(e.message);
  } finally {
    const overflow = await page.evaluate(() => {
      const main = document.querySelector('#main-content') ?? document.documentElement;
      return { document: document.documentElement.scrollWidth - innerWidth, main: main.scrollWidth - main.clientWidth };
    });
    result.metrics.overflow = overflow;
    if (overflow.document > 1 || overflow.main > 1) result.errors.push(`页面横溢出 ${JSON.stringify(overflow)}`);
    await page.screenshot({ path: join(out, screenshot), animations: 'disabled' });
    await ctx.close();
  }
  console.log(screenshot, result.errors.length ? result.errors.join('; ') : 'OK');
}

try {
  for (const size of [[320, 760, 'light'], [390, 844, 'dark'], [1366, 768, 'light']]) {
    await check('web-workbench', '/workbench', composer, size);
    await check('executions', '/executions', records, size);
    await check('executor', '/executors/ex-3001', executor, size);
    if (size[0] >= 1024) await check('tasks', '/tasks', records, size);
  }
  for (const size of [[800, 560, 'dark'], [1440, 900, 'light']]) {
    await check('desktop-workbench', '#workbench', composer, size);
    await check('settings', '#config', settings, size);
  }
  for (const fail of [false, true]) {
    const scenario = activeSession({ fail, measure, expect, out });
    await check(fail ? 'active-retry' : 'active-approval', scenario.path, scenario.probe, [1440, 900, 'light'], scenario);
  }
  if (report.cases.some(c => c.errors.length)) process.exitCode = 1;
} finally {
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await browser.close();
}
