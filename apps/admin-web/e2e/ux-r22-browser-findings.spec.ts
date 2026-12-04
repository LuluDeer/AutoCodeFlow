/**
 * R22/task-89 真浏览器验收（真实 Chromium + route-mock，第 4 级）。
 *
 * A. `GET /api/tasks` 返回 `200 + {}` / `200 + null` / `200 + not json`：
 *    改前 `tasksApi.list` 无运行时 shape 校验，页面把「接口坏了」渲染成
 *    「共 0 个任务 / 暂无任务」，零错误提示；改后必须显示 StateError，
 *    且计数与空态文案都不得出现。
 * 控制组：`{items:[], total:0}` 是**真的没数据**，必须仍显示正常空态，
 *    错误块不得出现（不能把正例误报成错误）。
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
    [JSON.stringify({ state: { token: 'r22-token', refreshToken: 'r22-refresh', user: USER }, version: 0 })],
  );
  await page.route('**/api/**', apiHandler);
}

type ListState = {
  rows: number;
  totalText: boolean;
  emptyText: boolean;
  stateError: boolean;
  errorText: string;
  skeleton: boolean;
};

async function readListState(page: Page): Promise<ListState> {
  return page.evaluate(() => {
    const text = document.body.textContent ?? '';
    const stateError = document.querySelector('[data-testid="state-error"]');
    return {
      rows: document.querySelectorAll('.ant-table-tbody .ant-table-row').length,
      totalText: text.includes('共 0 个任务') || text.includes('共 0 条'),
      emptyText: text.includes('暂无任务'),
      stateError: !!stateError,
      errorText: stateError?.textContent ?? '',
      skeleton: !!document.querySelector('.ant-skeleton, [data-testid="loading-table"]'),
    };
  });
}

async function waitForSettled(page: Page, calls: () => number): Promise<void> {
  await expect.poll(calls, { timeout: 15_000 }).toBeGreaterThan(0);
  await expect.poll(async () => {
    const s = await readListState(page);
    return s.stateError || s.totalText || s.emptyText;
  }, { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(400);
}

test.describe('R22/task-89 A：畸形 GET /api/tasks 不得伪装成空列表', () => {
  for (const malformed of [
    { label: '200 + {}', body: '{}' },
    { label: '200 + null', body: 'null' },
    { label: '200 + not json', body: 'not json' },
  ]) {
    test(`${malformed.label} → 显示错误态，不出现「共 0 个任务 / 暂无任务」`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await prepare(page);
      let taskCalls = 0;
      await page.route(/\/api\/tasks(\?.*)?$/, (route) => {
        taskCalls += 1;
        return route.fulfill({ status: 200, contentType: 'application/json', body: malformed.body });
      });

      await page.goto('/tasks');
      await waitForSettled(page, () => taskCalls);
      const state = await readListState(page);
      test.info().annotations.push({
        type: `R22-A-measured-${malformed.label}`,
        description: JSON.stringify({ taskCalls, ...state }),
      });
      console.log(`[R22-A] ${malformed.label}: ${JSON.stringify({ taskCalls, ...state })}`);

      expect(state.stateError, `无错误提示：${JSON.stringify(state)}`).toBe(true);
      expect(state.errorText, '错误块未说明是分页响应无效').toContain('任务列表分页响应无效');
      expect(state.totalText, '错误态仍显示「共 0 个任务」').toBe(false);
      expect(state.emptyText, '错误态仍显示「暂无任务」').toBe(false);
      expect(state.rows, '错误态不应有数据行').toBe(0);
    });
  }

  test('控制组 {items:[], total:0} → 正常空态，不误报错误', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepare(page);
    let taskCalls = 0;
    await page.route(/\/api\/tasks(\?.*)?$/, (route) => {
      taskCalls += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [], total: 0, page: 1, pageSize: 20, totalPages: 0 }),
      });
    });

    await page.goto('/tasks');
    await expect(page.locator('[data-testid="tasklist-total"]')).toContainText('共 0 条', { timeout: 15_000 });
    // 等表格空态文案真正挂载（底栏计数与表格空态不是同一帧提交）。
    await expect(page.getByText('暂无任务').first()).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(200);
    const state = await readListState(page);
    test.info().annotations.push({
      type: 'R22-A-measured-empty-control',
      description: JSON.stringify({ taskCalls, ...state }),
    });
    console.log(`[R22-A] 真空列表控制组: ${JSON.stringify({ taskCalls, ...state })}`);

    expect(state.stateError, '真空列表被误报成错误态').toBe(false);
    expect(state.emptyText, '真空列表应显示「暂无任务」').toBe(true);
    expect(state.totalText, '真空列表应显示「共 0 个任务」').toBe(true);
    expect(state.rows).toBe(0);
  });
});
