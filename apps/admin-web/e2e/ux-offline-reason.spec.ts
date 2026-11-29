/**
 * UX 第 4 级验收：执行器列表页离线原因徽标 + 诊断三行 + 原因筛选真实浏览器路径。
 *
 * 与 diagoffline-reason.test.tsx（组件级）互补：本例用真前端产物 + route-mock
 * GET /executors，覆盖 /executors 整页 —— 用户能看到三态徽标、离线行的心跳/失败
 * 次数/建议动作，并能在「离线原因」下拉筛选后只剩目标行。不连真后端。
 *
 * 选择器来源（CodeGraph 核实，逐字）：
 *  - ExecutorListPage.tsx:147  data-testid="diagoffline"（原因徽标容器）
 *  - ExecutorListPage.tsx:153-161  最后心跳 / 连续心跳失败 / 建议动作 三行
 *  - ExecutorListPage.tsx:625-632  离线原因下拉（placeholder diagoffline.filter.all）
 *  - diagoffline.zh.ts:3-20  badge/action/filter 文案
 *  - diagoffline-reason.test.tsx:22-86  manual/stale_timeout/null 期望文案口径
 */
import { test, expect, type Page } from '@playwright/test';

const USER = { id: 1, username: 'admin', email: 'admin@autoflow.local', role: 'admin' };
const ISO = (offset = 0) => new Date(Date.now() + offset).toISOString();

function json(body: unknown, status = 200) {
  return { status, contentType: 'application/json', body: JSON.stringify(body) };
}

// 三台离线执行器：主动下线 / 心跳超时 / 原因未知(null)
const EXECUTORS = [
  {
    id: 'ex-manual', name: 'exec-manual', address: '10.0.0.1:3100', type: 'desktop',
    status: 'offline', offlineReason: 'manual', lastHeartbeat: ISO(-120000),
    consecutiveHeartbeatMisses: 0, failedTaskCount: 2, dispatchMode: 'push',
    createdAt: ISO(-9e6), updatedAt: ISO(-120000),
  },
  {
    id: 'ex-stale', name: 'exec-stale', address: '10.0.0.2:3100', type: 'desktop',
    status: 'offline', offlineReason: 'stale_timeout', lastHeartbeat: ISO(-600000),
    consecutiveHeartbeatMisses: 3, failedTaskCount: 7, dispatchMode: 'push',
    createdAt: ISO(-9e6), updatedAt: ISO(-600000),
  },
  {
    id: 'ex-null', name: 'exec-unknown', address: '10.0.0.3:3100', type: 'desktop',
    status: 'offline', offlineReason: null, lastHeartbeat: null,
    consecutiveHeartbeatMisses: null, failedTaskCount: 0, dispatchMode: 'push',
    createdAt: ISO(-9e6), updatedAt: ISO(-9e6),
  },
];

async function stubApi(page: Page) {
  await page.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    if (req.method() !== 'GET') return route.fulfill(json({ ok: true }, 201));
    if (path === '/auth/oidc/status') return route.fulfill(json({ enabled: false }));
    if (path === '/auth/profile') return route.fulfill(json(USER));
    if (path === '/executors') return route.fulfill(json(EXECUTORS));
    if (path === '/executors/groups') return route.fulfill(json([]));
    if (path === '/executors/tags') return route.fulfill(json([]));
    if (path === '/executors/runtime-config') {
      return route.fulfill(json({ heartbeatIntervalMs: 30000, heartbeatTimeoutMultiplier: 3, heartbeatTimeoutMs: 90000 }));
    }
    if (path === '/executors/mine') return route.fulfill(json([]));
    if (path.startsWith('/metrics/')) return route.fulfill(json([]));
    if (path === '/agent/inbox/counts') return route.fulfill(json({ degraded: false }));
    return route.fulfill(json([], 404));
  });
}

async function authenticated(page: Page) {
  await page.addInitScript(([auth]) => {
    localStorage.setItem('autoflow-auth', auth);
    localStorage.setItem('autoflow-lang', 'zh');
  }, [JSON.stringify({ state: { token: 'ux-stub-access', refreshToken: 'ux-stub-refresh', user: USER }, version: 0 })]);
}

/** antd Table 行：列表以 address 为主标识（name 不在行文本里），用它定位诊断容器祖先。 */
function rowByName(page: Page, name: string) {
  return page.locator('tr').filter({ hasText: name });
}

test.describe('执行器离线原因浏览器验收（route-mock）', () => {
  test('三台离线执行器显示三态徽标 + 心跳/失败次数/建议动作', async ({ page }) => {
    await stubApi(page);
    await authenticated(page);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/executors');
    await expect(rowByName(page, '10.0.0.1:3100')).toBeVisible({ timeout: 15_000 });

    const manualDiag = rowByName(page, '10.0.0.1:3100').getByTestId('diagoffline');
    await expect(manualDiag).toContainText('主动下线');
    await expect(manualDiag).toContainText('连续心跳失败: 0');
    await expect(manualDiag).toContainText('建议动作: 重新上线');
    await expect(manualDiag).toContainText('最后心跳:');

    const staleDiag = rowByName(page, '10.0.0.2:3100').getByTestId('diagoffline');
    await expect(staleDiag).toContainText('心跳超时');
    await expect(staleDiag).toContainText('连续心跳失败: 3');
    await expect(staleDiag).toContainText('建议动作: 检查网络/执行器进程');

    const unknownDiag = rowByName(page, '10.0.0.3:3100').getByTestId('diagoffline');
    await expect(unknownDiag).toContainText('在线/未知');
    await expect(unknownDiag).toContainText('连续心跳失败: 未知');
    await expect(unknownDiag).toContainText('建议动作: 查看执行器日志或重新注册');
    expect(errors).toEqual([]);
  });

  test('选「主动下线」原因筛选后只剩 manual 一台', async ({ page }) => {
    await stubApi(page);
    await authenticated(page);
    await page.goto('/executors');
    await expect(rowByName(page, '10.0.0.1:3100')).toBeVisible({ timeout: 15_000 });

    // 离线原因下拉：placeholder = diagoffline.filter.all「全部离线原因」
    // 沿用 b2-efficiency.spec.ts:220 的 .ant-select + hasText 定位（antd placeholder 非 input 属性）
    const reasonSelect = page.locator('.ant-select', { hasText: '全部离线原因' }).first();
    await reasonSelect.click();
    await page.locator('.ant-select-item-option', { hasText: '主动下线' }).click();

    await expect(rowByName(page, '10.0.0.1:3100')).toBeVisible();
    await expect(rowByName(page, '10.0.0.2:3100')).toHaveCount(0);
    await expect(rowByName(page, '10.0.0.3:3100')).toHaveCount(0);
  });
});
