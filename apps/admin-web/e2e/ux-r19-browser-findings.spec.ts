/**
 * R19 真浏览器验收（真实 Chromium + route-mock，第 4 级）：深链关闭后的 URL
 * 持久化 / 恢复类缺陷——只有真实浏览器（真的 history、真的 reload）才能暴露。
 *
 * A. `/sops?sop=sop-5001&assignment=<uuid>` 打开详情抽屉后，点关闭按钮 / 点遮罩 /
 *    按 ESC 三条关闭路径都必须把 `sop`、`assignment` 从查询串删除（只删这两个键，
 *    保留 `project` 等其它键）；关闭后 reload 不得再次拉起抽屉。
 * B. `/applications/app-2001?project=<uuid>` 切到「部署实例」Tab 必须保留
 *    `project`（全局当前项目上下文）与其它查询键，顶部项目选择器不得回落到
 *    「全部项目」。
 *
 * 前置：scripts/playwright.ux-stub.config.ts 的 build+preview（route-mock 离线
 * 夹具，不连后端），testMatch `/e2e\/ux-.*\.spec\.ts$/` 收住本文件。
 */
import { test, expect, type Page } from '@playwright/test';
import { apiHandler, USER } from '../scripts/ux-walkthrough.mjs';

/** 合法 UUID 形状（useProjectFilter 的 UUID_SHAPE 只收这种值；与 R18 报告的 <uuid> 同形）。 */
const PROJECT_UUID = '7c2e1b90-bbbb-4bcd-8e2f-0123456789ab';
const ASSIGNMENT_UUID = '8d3f2ca1-cccc-4cde-9f30-123456789abc';

async function prepare(page: Page): Promise<void> {
  await page.addInitScript(
    ([auth]) => {
      localStorage.setItem('autoflow-auth', auth);
      localStorage.setItem('autoflow-lang', 'zh');
    },
    [JSON.stringify({ state: { token: 'r19-token', refreshToken: 'r19-refresh', user: USER }, version: 0 })],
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
    tab: params.get('tab'),
  };
}

test.describe('R19 真浏览器缺陷验收', () => {
  test('A · Sops 关闭三条路径都清掉 sop/assignment，reload 不重开', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepare(page);
    const deepLink = `/sops?sop=sop-5001&assignment=${ASSIGNMENT_UUID}&project=${PROJECT_UUID}&keep=me`;

    const measured: Record<string, unknown> = {};

    // 路径 1：点关闭按钮（antd Drawer 默认 X）
    await page.goto(deepLink);
    await expect(page.locator('.ant-drawer.ant-drawer-open')).toBeVisible({ timeout: 15_000 });
    measured.beforeClose = { url: page.url(), drawerOpen: await drawerOpen(page) };
    await page.locator('.ant-drawer-close').click();
    await expect(page.locator('.ant-drawer.ant-drawer-open')).toHaveCount(0);
    measured.afterCloseButton = { url: page.url(), query: querySnapshot(page.url()), drawerOpen: await drawerOpen(page) };

    // 路径 2：点遮罩
    await page.goto(deepLink);
    await expect(page.locator('.ant-drawer.ant-drawer-open')).toBeVisible({ timeout: 15_000 });
    await page.locator('.ant-drawer-mask').click({ position: { x: 40, y: 400 } });
    await expect(page.locator('.ant-drawer.ant-drawer-open')).toHaveCount(0);
    measured.afterMask = { url: page.url(), query: querySnapshot(page.url()), drawerOpen: await drawerOpen(page) };

    // 路径 3：按 ESC
    await page.goto(deepLink);
    await expect(page.locator('.ant-drawer.ant-drawer-open')).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await expect(page.locator('.ant-drawer.ant-drawer-open')).toHaveCount(0);
    measured.afterEscape = { url: page.url(), query: querySnapshot(page.url()), drawerOpen: await drawerOpen(page) };

    // 关闭后 reload：不得因残留 sop 深链再次拉起抽屉
    await page.goto(deepLink);
    await expect(page.locator('.ant-drawer.ant-drawer-open')).toBeVisible({ timeout: 15_000 });
    await page.locator('.ant-drawer-close').click();
    await expect(page.locator('.ant-drawer.ant-drawer-open')).toHaveCount(0);
    await page.reload();
    await page.waitForTimeout(1_200);
    measured.afterReload = { url: page.url(), query: querySnapshot(page.url()), drawerOpen: await drawerOpen(page) };
    test.info().annotations.push({ type: 'R19-A-measured', description: JSON.stringify(measured) });

    // 三条关闭路径的查询串断言
    for (const key of ['afterCloseButton', 'afterMask', 'afterEscape']) {
      const item = measured[key] as { url: string; query: Record<string, string | null> };
      expect(item.url, `${key} 关闭后 URL 仍含 sop=：${item.url}`).not.toContain('sop=');
      expect(item.query.sop, `${key} 关闭后 sop 参数仍存在`).toBeNull();
      expect(item.query.assignment, `${key} 关闭后 assignment 参数仍存在`).toBeNull();
      // 只删这两个键：其它查询参数原样保留
      expect(item.query.project, `${key} 误删 project`).toBe(PROJECT_UUID);
      expect(item.query.keep, `${key} 误删 keep`).toBe('me');
    }
    // 关闭后 reload：抽屉不得打开
    const reload = measured.afterReload as { url: string; query: Record<string, string | null>; drawerOpen: boolean };
    expect(reload.query.sop, `reload 后 URL 仍含 sop：${reload.url}`).toBeNull();
    expect(reload.drawerOpen, `reload 后抽屉仍被深链拉起：${reload.url}`).toBe(false);
  });

  test('B · ApplicationDetail 切 Tab 保留 project 与其它查询键', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepare(page);
    await page.goto(`/applications/app-2001?project=${PROJECT_UUID}&keep=me`);
    await expect(page.locator('.ant-tabs')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-testid="project-switcher"]')).toBeVisible();

    const before = { url: page.url(), projectSwitcher: await projectSwitcherText(page) };
    await page.getByRole('tab', { name: /部署实例/ }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('deployments');
    const after = { url: page.url(), projectSwitcher: await projectSwitcherText(page) };
    test.info().annotations.push({ type: 'R19-B-measured', description: JSON.stringify({ before, after }) });

    const query = querySnapshot(after.url);
    expect(query.project, `切 Tab 后 project 丢失：${after.url}`).toBe(PROJECT_UUID);
    expect(query.keep, `切 Tab 后 keep 丢失：${after.url}`).toBe('me');
    expect(after.projectSwitcher, `切 Tab 后项目选择器=${after.projectSwitcher}，应从 ${before.projectSwitcher} 保持不变`).toBe(before.projectSwitcher);
    expect(after.projectSwitcher).toContain(PROJECT_UUID);
  });
});
