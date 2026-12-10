/**
 * R21/task-86 真浏览器验收（真实 Chromium + route-mock，第 4 级）。
 *
 * 本轮换维度：数据量边界 + 错误态真实渲染。
 *
 * A. `/tasks?page=999`：服务端分页越界页。旧实现只在删除最后一行的路径做了
 *    `page-1` 钳制；深链/分享带来的越界页没有任何回收——表格 0 行、空态写
 *    「暂无任务 创建第一个任务」，底栏却写「共 5 条」，自相矛盾。本 spec 断言
 *    越界页自动回落到末尾有数据页、URL 的 page 键被清掉，且 `project`/`keep`
 *    等非受控键原样保留。
 * B. `/tasks` 翻到第 2 页：旧实现不重置滚动。用户必须滚到底部才能点页码，
 *    换页后浏览器保持 scrollY（实测 868），第 1 行被顶到视口上方（top=-482）；
 *    本 spec 断言换页后表格首行重新可见。
 * C. `GET /api/projects` 返回 HTTP 200 + `{}`（合法 JSON、错误形状）：旧实现
 *    `projectOptions.filter(...)` 抛 TypeError，整个路由落到「页面出错了」错误
 *    边界（所有页面都不可用，因为项目切换器在 MainLayout）。本 spec 断言壳层
 *    降级为「全部项目」且任务列表照常渲染。
 *
 * 前置：`apps/admin-web/scripts/playwright.ux-stub.config.ts` 的 build+preview
 * （真实构建产物，不连后端），testMatch `/e2e\/ux-.*\.spec\.ts$/` 收住本文件。
 */
import { test, expect, type Page } from '@playwright/test';
import { apiHandler, USER } from '../scripts/ux-walkthrough.mjs';

async function prepare(page: Page): Promise<void> {
  await page.addInitScript(
    ([auth]) => {
      localStorage.setItem('autoflow-auth', auth);
      localStorage.setItem('autoflow-lang', 'zh');
    },
    [JSON.stringify({ state: { token: 'r21-token', refreshToken: 'r21-refresh', user: USER }, version: 0 })],
  );
  await page.route('**/api/**', apiHandler);
}

function query(page: Page, key: string): string | null {
  return new URL(page.url()).searchParams.get(key);
}

/** 45 行数据 + 3 页：用于翻页滚动位置断言（第 2 页仍满 20 行，页面高度不塌，滚动位置不会被浏览器钳回）。 */
async function routePagedTasks(page: Page): Promise<void> {
  const rows = Array.from({ length: 45 }, (_, i) => ({
    id: `t-r21-${i}`,
    name: `R21 分页任务 ${String(i).padStart(2, '0')}`,
    status: 'active',
    triggerType: 'manual',
    runtime: 'python',
    priority: 2,
    maxRetry: 0,
    timeout: 60,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }));
  await page.route(/\/api\/tasks(\?.*)?$/, (route) => {
    const params = new URL(route.request().url()).searchParams;
    const pageNo = Number(params.get('page') ?? 1);
    const pageSize = Number(params.get('pageSize') ?? 20);
    const start = (pageNo - 1) * pageSize;
    const items = rows.slice(start, start + pageSize);
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items, total: rows.length, page: pageNo, pageSize, totalPages: Math.ceil(rows.length / pageSize), list: items }),
    });
  });
}

test.describe('R21 真浏览器缺陷验收', () => {
  test('A · TaskListPage 越界页自动回落到有数据页，保留非受控 URL 键', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepare(page);
    const taskRequests: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname === '/api/tasks') taskRequests.push(url.search);
    });

    await page.goto('/tasks?page=999&project=default&keep=me');
    await expect(page.locator('[data-testid="tasklist-total"]')).toContainText('共 5 条', { timeout: 15_000 });

    // 修复前：0 行 +「暂无任务 创建第一个任务」，page 留在 999。
    // 修复后：自动回落到有数据的第 1 页，空态消失、5 行数据回来。
    await expect(page.locator('.ant-table-tbody .ant-table-row')).toHaveCount(5, { timeout: 10_000 });
    await expect(page.locator('.ant-empty')).toHaveCount(0);
    expect(query(page, 'page'), `越界页未回收：${page.url()}`).toBeNull();
    expect(query(page, 'project'), `越界页回收误删 project：${page.url()}`).toBe('default');
    expect(query(page, 'keep'), `越界页回收误删 keep：${page.url()}`).toBe('me');

    // 请求序列：先按深链打 page=999，随后必须补发一页有数据的请求（page=1）。
    expect(taskRequests.some((search) => search.includes('page=999')), JSON.stringify(taskRequests)).toBe(true);
    const lastPage = taskRequests.length > 0 ? new URLSearchParams(taskRequests[taskRequests.length - 1]).get('page') : null;
    expect(lastPage === null || lastPage === '1', `恢复后最后一发仍是越界页：${JSON.stringify(taskRequests)}`).toBe(true);
    test.info().annotations.push({ type: 'R21-A-measured', description: JSON.stringify({ url: page.url(), requests: taskRequests, rows: 5 }) });
  });

  test('B · TaskListPage 换页后滚动回列表顶部，首行重新可见', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    // CI 慢机实测（run 48602369129）：`html { scroll-behavior: smooth }` 下
    // Playwright 点页码前的「滚到底部」本身是一段动画；复位滚动在动画未结束时
    // 发出，两条平滑滚动互相接管，最终停在 -303.53（正是页码按钮的位置）。
    // 这不是产品回归——本用例验的是「换页后回到列表顶部」这条契约，不是动画。
    // 走 App 已支持的 reducedMotion 分支（acf-motion.css 把 scroll-behavior 压回
    // auto），让所有滚动瞬时完成，把动画竞态从判据里去掉。
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await prepare(page);
    await routePagedTasks(page);
    await page.goto('/tasks');
    await expect(page.locator('.ant-table-tbody .ant-table-row')).toHaveCount(20, { timeout: 15_000 });

    // 点击底栏页码前必须先滚到底部；修复前换页后 scrollY 保持 868、首行 top=-482。
    await page.locator('.ant-pagination-item-2').click();
    await expect(page.locator('.ant-pagination-item-2')).toHaveClass(/ant-pagination-item-active/);
    await expect(page.locator('.ant-table-tbody .ant-table-row')).toHaveCount(20, { timeout: 10_000 });
    // 滚动复位是数据刷新后的异步副作用（useEffect），慢 runner 上可能晚于
    // toHaveCount 一拍；用 poll 等首行进入视口，避免把竞态报成回归。
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const first = document.querySelector('.ant-table-tbody .ant-table-row');
            const rect = first?.getBoundingClientRect();
            return rect ? rect.top : null;
          }),
        { timeout: 5_000, message: '换页后首行应回到视口内（滚动复位未生效）' },
      )
      .toBeGreaterThanOrEqual(0);
    const measured = await page.evaluate(() => {
      const first = document.querySelector('.ant-table-tbody .ant-table-row');
      const rect = first?.getBoundingClientRect();
      return { scrollY: window.scrollY, firstRowTop: rect?.top ?? null, innerHeight: window.innerHeight };
    });
    test.info().annotations.push({ type: 'R21-B-measured', description: JSON.stringify(measured) });
    expect(measured.firstRowTop, `换页后首行不在视口内：${JSON.stringify(measured)}`).not.toBeNull();
    expect(measured.firstRowTop!, `换页后首行被顶到视口上方：${JSON.stringify(measured)}`).toBeGreaterThanOrEqual(0);
    expect(measured.firstRowTop!, `换页后首行在视口下方：${JSON.stringify(measured)}`).toBeLessThan(measured.innerHeight);
  });

  test('C · malformed GET /api/projects 不得炸掉 MainLayout，任务列表照常渲染', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepare(page);
    let projectsCalls = 0;
    // 合法 JSON、错误形状：200 + {}（后端契约漂移 / 网关改包的真实形态）。
    await page.route(/\/api\/projects(\?.*)?$/, (route) => {
      projectsCalls += 1;
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.goto('/tasks');
    // 等 /api/projects 的 200+{} 真的回来（不回来则断言会打空）。
    await expect.poll(() => projectsCalls, { timeout: 10_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(600);
    // 修复前：projectOptions.filter 抛 TypeError → 路由错误边界（页面出错了）。
    await expect(page.locator('[data-testid="route-error-boundary"]')).toHaveCount(0, { timeout: 10_000 });
    await expect(page.locator('[data-testid="tasklist-panel"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.ant-table-tbody .ant-table-row')).toHaveCount(5, { timeout: 15_000 });
    await expect(page.locator('[data-testid="project-switcher"]')).toContainText('全部项目');
    expect(projectsCalls, '项目切换器数据源未被请求，断言可能打空').toBeGreaterThan(0);
    test.info().annotations.push({ type: 'R21-C-measured', description: JSON.stringify({ projectsCalls, url: page.url(), rows: 5 }) });
  });
});
