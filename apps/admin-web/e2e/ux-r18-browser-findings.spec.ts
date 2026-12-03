/**
 * R18 真浏览器验收（真实 Chromium + route-mock，第 4 级）：交互状态持久化与
 * a11y 焦点环——两类只有真实浏览器/真实事件时序才能暴露的缺陷。
 *
 * A. 批量删除进行中，单行删除按钮仍可点击：同一条任务会被批量与单行各删一次
 *    （实测请求序列 batch-delete → single-delete:/api/tasks/t-1001）；且批量条
 *    四个按钮共用 `batchLoading`，只点「批量删除」时四个按钮同时转圈。
 * B. TaskList 触发 Modal：antd/rc-dialog 的 useLockFocus 只在 `focusin` 时回拉，
 *    从最后一个可聚焦元素按 Tab 落到 `<body>`（无 focusin），document.activeElement
 *    实测为 BODY；下一次 Tab 才回到弹窗「关闭」。
 *
 * 前置：真实 dev server（PLAYWRIGHT_BASE_URL）或 scripts/playwright.ux-stub.config.ts
 * 的 build+preview（route-mock 离线夹具，不连后端）。
 */
import { test, expect, type Page } from '@playwright/test';
import { apiHandler, USER } from '../scripts/ux-walkthrough.mjs';

async function prepare(page: Page): Promise<void> {
  await page.addInitScript(
    ([auth]) => {
      localStorage.setItem('autoflow-auth', auth);
      localStorage.setItem('autoflow-lang', 'zh');
    },
    [JSON.stringify({ state: { token: 'r18-token', refreshToken: 'r18-refresh', user: USER }, version: 0 })],
  );
  await page.route('**/api/**', apiHandler);
}

test.describe('R18 真浏览器缺陷验收', () => {
  test('A1 · 批量删除在途时单行删除必须禁用，且只有当前批量按钮 loading', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepare(page);
    let batchDeleteStarted = 0;
    const singleDeletes: string[] = [];
    // 后注册的 route 先执行：延迟批量删除，并记录单行 DELETE 是否仍被发出。
    await page.route('**/api/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname === '/api/tasks/batch/delete') {
        batchDeleteStarted += 1;
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([{ id: 't-1001' }]),
        });
      }
      if (req.method() === 'DELETE' && /^\/api\/tasks\/[^/]+$/.test(url.pathname)) {
        singleDeletes.push(url.pathname);
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      }
      return apiHandler(route);
    });

    await page.goto('/tasks');
    await expect(page.locator('.ant-table-tbody tr.ant-table-row').first()).toBeVisible({ timeout: 15_000 });
    await page.locator('.ant-table-tbody tr.ant-table-row .ant-checkbox-input').first().click();
    const bulkBar = page.locator('.lpx-bulkbar');
    await expect(bulkBar).toBeVisible();
    const batchDelete = bulkBar.getByRole('button', { name: /批量删除/ });
    await batchDelete.click();
    await page.locator('.ant-popconfirm:visible .ant-btn-primary').click();
    await expect.poll(() => batchDeleteStarted).toBe(1);
    await page.waitForTimeout(300);

    const loadingTexts = (await page.locator('.lpx-bulkbar button.ant-btn-loading').allInnerTexts())
      .map((text) => text.replace(/\s+/g, ''));
    const rowDelete = page.locator('.ant-table-tbody tr.ant-table-row').first().locator('button[aria-label="删除"]');
    const rowDeleteDisabled = await rowDelete.isDisabled();
    test.info().annotations.push({
      type: 'R18-A1-measured',
      description: JSON.stringify({ loadingTexts, rowDeleteDisabled, batchDeleteStarted }),
    });

    expect(loadingTexts, `批量删除在途时 loading 按钮应只有「批量删除」，实测 ${JSON.stringify(loadingTexts)}`).toEqual(['批量删除']);
    expect(rowDeleteDisabled, '批量删除在途时同页单行删除按钮必须禁用').toBe(true);
    // 即使程序化触发 disabled 按钮也不得发出第二个 DELETE。
    await rowDelete.evaluate((el) => (el as HTMLButtonElement).click());
    await page.waitForTimeout(300);
    expect(singleDeletes, `批量删除在途时仍发出了单行 DELETE：${singleDeletes.join(',')}`).toEqual([]);
  });

  test('A2 · 批量暂停二次确认的按钮文案不得复用「删除」', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepare(page);
    await page.goto('/tasks');
    await expect(page.locator('.ant-table-tbody tr.ant-table-row').first()).toBeVisible({ timeout: 15_000 });
    await page.locator('.ant-table-tbody tr.ant-table-row .ant-checkbox-input').first().click();
    await page.locator('.lpx-bulkbar').getByRole('button', { name: /批量暂停/ }).click();
    const okText = (await page.locator('.ant-popconfirm:visible .ant-btn-primary').innerText()).replace(/\s+/g, '');
    test.info().annotations.push({ type: 'R18-A2-measured', description: JSON.stringify({ okText }) });
    expect(okText, `批量暂停的确认按钮文案实测为「${okText}」，不能是删除专用文案`).toBe('确认');
  });

  test('B · 触发 Modal 内 Tab 到末尾后焦点必须回到弹窗内，不得落到 body', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepare(page);
    await page.goto('/tasks');
    await expect(page.locator('.ant-table-tbody tr.ant-table-row').first()).toBeVisible({ timeout: 15_000 });
    await page.locator('button[aria-label="立即执行"]').first().click();
    await expect(page.locator('.ant-modal')).toBeVisible({ timeout: 10_000 });

    const visibleButtons = page.locator('.ant-modal button:visible');
    await visibleButtons.last().focus();
    await page.keyboard.press('Tab');
    const forward = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return { tag: el?.tagName ?? null, inModal: !!el?.closest('.ant-modal'), html: el?.outerHTML.slice(0, 120) ?? null };
    });

    await visibleButtons.first().focus();
    await page.keyboard.press('Shift+Tab');
    const backward = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return { tag: el?.tagName ?? null, inModal: !!el?.closest('.ant-modal'), html: el?.outerHTML.slice(0, 120) ?? null };
    });
    test.info().annotations.push({
      type: 'R18-B-measured',
      description: JSON.stringify({ forward, backward }),
    });

    expect(forward.inModal, `Tab 后 activeElement=${forward.tag} ${forward.html}，跑出了 .ant-modal`).toBe(true);
    expect(forward.tag).not.toBe('BODY');
    expect(backward.inModal, `Shift+Tab 后 activeElement=${backward.tag} ${backward.html}，跑出了 .ant-modal`).toBe(true);
    expect(backward.tag).not.toBe('BODY');
  });
});
