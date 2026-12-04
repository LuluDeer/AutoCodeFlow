/**
 * R20/task-82 真浏览器验收（真实 Chromium + route-mock，第 4 级）。
 *
 * A. `/projects?project=default&keep=me`：ProjectsPage 的 URL 回写此前用
 *    `new URLSearchParams()` 整体重建，只保留 q/page/pageSize ⇒ 首帧就把
 *    `project`（MainLayout 全局项目上下文）与其它键清掉。本 spec 断言挂载后与
 *    输入关键字后 URL 仍保留这些键，顶部项目选择器不回落为「全部项目」。
 * B. `/sops?sop=<missing>`：深链单取失败时旧实现把 `sop` / `assignment` 留在
 *    URL 里——抽屉没打开，URL 却声称它是打开的；刷新会重复打同一发失败请求。
 *    本 spec 断言失败后 URL 只删这两个键、保留 `project`/`keep`，页内 StateError
 *    仍可见，且 reload 不再重试。
 *
 * 前置：`apps/admin-web/scripts/playwright.ux-stub.config.ts` 的 build+preview
 * （真实构建产物，不连后端），testMatch `/e2e\/ux-.*\.spec\.ts$/` 收住本文件。
 */
import { test, expect, type Page } from '@playwright/test';
import { apiHandler, USER } from '../scripts/ux-walkthrough.mjs';

const ASSIGNMENT_UUID = '8d3f2ca1-cccc-4cde-9f30-123456789abc';

async function prepare(page: Page): Promise<void> {
  await page.addInitScript(
    ([auth]) => {
      localStorage.setItem('autoflow-auth', auth);
      localStorage.setItem('autoflow-lang', 'zh');
    },
    [JSON.stringify({ state: { token: 'r20-token', refreshToken: 'r20-refresh', user: USER }, version: 0 })],
  );
  await page.route('**/api/**', apiHandler);
}

async function drawerOpen(page: Page): Promise<boolean> {
  const open = page.locator('.ant-drawer.ant-drawer-open');
  return (await open.count()) > 0 && (await open.first().isVisible());
}

async function projectSwitcherText(page: Page): Promise<string> {
  return (await page.locator('[data-testid="project-switcher"]').innerText()).replace(/\s+/g, ' ').trim();
}

function querySnapshot(url: string): Record<string, string | null> {
  const params = new URL(url).searchParams;
  return {
    sop: params.get('sop'),
    assignment: params.get('assignment'),
    project: params.get('project'),
    keep: params.get('keep'),
    q: params.get('q'),
    page: params.get('page'),
  };
}

test.describe('R20 真浏览器收尾验收', () => {
  test('A · ProjectsPage 回写 URL 时保留 project 上下文与其它键', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepare(page);
    await page.goto('/projects?project=default&keep=me');
    await expect(page.getByText('默认项目').first()).toBeVisible({ timeout: 15_000 });

    // 首帧的 URL 回写（useEffect 在挂载时立即跑）不得清掉 project/keep。
    await expect.poll(() => querySnapshot(page.url()).project).toBe('default');
    const before = { url: page.url(), switcher: await projectSwitcherText(page) };

    // 输入关键字触发 q 回写：仍然只动 q/page/pageSize，不得整体替换查询串。
    await page.getByPlaceholder('搜索项目名称或描述').fill('数据');
    await expect.poll(() => querySnapshot(page.url()).q).toBe('数据');
    const after = { url: page.url(), switcher: await projectSwitcherText(page) };
    test.info().annotations.push({ type: 'R20-A-measured', description: JSON.stringify({ before, after }) });

    const query = querySnapshot(after.url);
    expect(query.project, `输入关键字后 project 丢失：${after.url}`).toBe('default');
    expect(query.keep, `输入关键字后 keep 丢失：${after.url}`).toBe('me');
    expect(after.switcher, `项目选择器从 ${before.switcher} 回落成 ${after.switcher}`).toBe(before.switcher);
    expect(after.switcher).toContain('默认项目');
  });

  test('B · Sops 深链加载失败清掉 sop/assignment，保留错误提示与其它键', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepare(page);
    let failedSopRequests = 0;
    // 在通用 apiHandler 之后注册：Playwright 后注册的路由优先，精确路径命中 500。
    await page.route('**/api/sop/sop-missing', async (route) => {
      failedSopRequests += 1;
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'SOP load boom', errorCode: 'SOP_LOAD_FAILED' }),
      });
    });

    const deepLink = `/sops?sop=sop-missing&assignment=${ASSIGNMENT_UUID}&project=default&keep=me`;
    await page.goto(deepLink);
    await expect(page.getByTestId('state-error')).toBeVisible({ timeout: 15_000 });
    expect(failedSopRequests, '深链单取失败后不得自动重试').toBe(1);

    const afterFail = {
      url: page.url(),
      query: querySnapshot(page.url()),
      drawerOpen: await drawerOpen(page),
      switcher: await projectSwitcherText(page),
    };
    test.info().annotations.push({ type: 'R20-B-measured', description: JSON.stringify(afterFail) });

    expect(afterFail.query.sop, `失败后 URL 仍含 sop：${afterFail.url}`).toBeNull();
    expect(afterFail.query.assignment, `失败后 URL 仍含 assignment：${afterFail.url}`).toBeNull();
    expect(afterFail.query.project, `失败后误删 project：${afterFail.url}`).toBe('default');
    expect(afterFail.query.keep, `失败后误删 keep：${afterFail.url}`).toBe('me');
    expect(afterFail.drawerOpen, `失败后抽屉不应打开：${afterFail.url}`).toBe(false);
    expect(afterFail.switcher).toContain('默认项目');

    // 刷新：URL 已干净 ⇒ 不得再打同一发失败请求，也不得显示深链错误。
    await page.reload();
    await page.waitForTimeout(1_200);
    expect(failedSopRequests, `reload 后仍重试深链：${page.url()}`).toBe(1);
    await expect(page.getByTestId('state-error')).toHaveCount(0);
    expect(await drawerOpen(page)).toBe(false);
  });
});
