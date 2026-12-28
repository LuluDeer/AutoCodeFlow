/**
 * R23/task-93 真浏览器验收（真实 Chromium + route-mock，第 4 级）。
 *
 * 两个代表性缺口：
 * A. `GET /api/users` 返回 `200 + {}` ⇒ 用户管理页把「读坏了」显示成
 *    「共 0 条 / 暂无用户」，零错误提示；
 * B. 收件箱的 `GET /api/app-deployments/approvals/pending` 返回 `200 + {}`
 *    ⇒ 部署审批小节 0 行、无 StateError。
 * 修复后两处都必须落到真错误态，且不再出现 0 条 / 暂无 的空态文案。
 * 正例控制组：真的空 `{items:[], total:0}` / `{data:[], total:0}` 仍正常空态。
 */
import { test, expect, type Page } from '@playwright/test';
import { apiHandler, USER } from '../scripts/ux-walkthrough.mjs';

async function prepare(page: Page): Promise<void> {
  await page.addInitScript(
    ([auth]) => {
      localStorage.setItem('autoflow-auth', auth);
      localStorage.setItem('autoflow-lang', 'zh');
    },
    [
      JSON.stringify({
        state: { token: 'r23-token', refreshToken: 'r23-refresh', user: USER },
        version: 0,
      }),
    ],
  );
  await page.route('**/api/**', apiHandler);
}

type UsersSnapshot = {
  rows: number;
  stateErrors: number;
  errorText: string;
  zeroCount: boolean;
  emptyText: boolean;
  bodySnippet: string;
};

async function readUsersState(page: Page): Promise<UsersSnapshot> {
  return page.evaluate(() => {
    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ').trim();
    const errors = Array.from(document.querySelectorAll('[data-testid="state-error"]'));
    return {
      rows: document.querySelectorAll('.ant-table-tbody .ant-table-row').length,
      stateErrors: errors.length,
      errorText: errors.map((e) => e.textContent ?? '').join(' | '),
      zeroCount: text.includes('共 0 条'),
      emptyText: text.includes('暂无用户'),
      bodySnippet: text.slice(0, 240),
    };
  });
}

type InboxSnapshot = {
  rows: number;
  sectionErrors: number;
  errorText: string;
  countText: string;
  emptyHint: boolean;
  bodySnippet: string;
};

async function readInboxState(page: Page): Promise<InboxSnapshot> {
  return page.evaluate(() => {
    const section = document.querySelector('[data-testid="inbox-section-deployments"]');
    const text = (section?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const errors = Array.from(section?.querySelectorAll('[data-testid="state-error"]') ?? []);
    return {
      rows: section?.querySelectorAll('[data-testid="inbox-row-deployments"]').length ?? 0,
      sectionErrors: errors.length,
      errorText: errors.map((e) => e.textContent ?? '').join(' | '),
      countText: (
        section?.querySelector('[data-testid="inbox-count-deployments"]')?.textContent ?? ''
      ).trim(),
      emptyHint: text.includes('本类暂无待办') || text.includes('本节暂无条目'),
      bodySnippet: text.slice(0, 240),
    };
  });
}

test.describe('R23/task-93 A：畸形 GET /api/users 不得伪装成空列表', () => {
  test('200 + {} → 显示错误态，不出现「共 0 条 / 暂无用户」', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepare(page);
    let userCalls = 0;
    await page.route(/\/api\/users(\?.*)?$/, (route) => {
      userCalls += 1;
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.goto('/users');
    await expect.poll(() => userCalls, { timeout: 15_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(1200);
    const before = await readUsersState(page);
    console.log(
      `[R23-A] users 200+{} route-mock snapshot: ${JSON.stringify({ userCalls, ...before })}`,
    );
    await expect
      .poll(async () => (await readUsersState(page)).stateErrors, { timeout: 15_000 })
      .toBeGreaterThan(0);

    const state = await readUsersState(page);
    test
      .info()
      .annotations.push({
        type: 'R23-A-measured',
        description: JSON.stringify({ userCalls, ...state }),
      });
    console.log(`[R23-A] users 200+{}: ${JSON.stringify({ userCalls, ...state })}`);

    expect(state.stateErrors, `无错误提示：${JSON.stringify(state)}`).toBeGreaterThan(0);
    expect(state.errorText).toContain('分页响应无效');
    expect(state.zeroCount, '错误态仍显示「共 0 条」').toBe(false);
    expect(state.emptyText, '错误态仍显示「暂无用户」').toBe(false);
    expect(state.rows).toBe(0);
  });

  test('控制组 {items:[], total:0} → 正常空态，不误报错误', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepare(page);
    await page.route(/\/api\/users(\?.*)?$/, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [], total: 0, page: 1, pageSize: 20 }),
      }),
    );

    await page.goto('/users');
    await expect(page.getByText('暂无用户').first()).toBeVisible({ timeout: 15_000 });
    const state = await readUsersState(page);
    test
      .info()
      .annotations.push({
        type: 'R23-A-measured-empty-control',
        description: JSON.stringify(state),
      });
    console.log(`[R23-A] users 正例控制组: ${JSON.stringify(state)}`);
    expect(state.stateErrors).toBe(0);
    expect(state.emptyText).toBe(true);
    expect(state.rows).toBe(0);
  });
});

test.describe('R23/task-93 B：收件箱部署审批畸形信封不得伪装成空小节', () => {
  test('200 + {} → 小节显示错误态，不显示 0 条/暂无', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepare(page);
    let pendingCalls = 0;
    await page.route(/\/api\/app-deployments\/approvals\/pending(\?.*)?$/, (route) => {
      pendingCalls += 1;
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.goto('/inbox');
    await expect.poll(() => pendingCalls, { timeout: 15_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(1200);
    const before = await readInboxState(page);
    console.log(
      `[R23-B] inbox pending 200+{} route-mock snapshot: ${JSON.stringify({ pendingCalls, ...before })}`,
    );
    await expect
      .poll(async () => (await readInboxState(page)).sectionErrors, { timeout: 15_000 })
      .toBeGreaterThan(0);

    const state = await readInboxState(page);
    test
      .info()
      .annotations.push({
        type: 'R23-B-measured',
        description: JSON.stringify({ pendingCalls, ...state }),
      });
    console.log(`[R23-B] inbox pending 200+{}: ${JSON.stringify({ pendingCalls, ...state })}`);

    expect(state.sectionErrors, `无错误提示：${JSON.stringify(state)}`).toBeGreaterThan(0);
    expect(state.errorText).toContain('分页响应无效');
    expect(state.countText).not.toContain('共 0');
    expect(state.emptyHint, '错误态仍显示空小节文案').toBe(false);
    expect(state.rows).toBe(0);
  });

  test('控制组 {data:[], total:0} → 正常空小节，不误报错误', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepare(page);
    await page.route(/\/api\/app-deployments\/approvals\/pending(\?.*)?$/, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [], total: 0 }),
      }),
    );

    await page.goto('/inbox');
    // 新 IA 默认折叠已确认清空的小节：空控制组的小节在 DOM 中保留但带 hidden，
    // 等待加载完成后由内容（空态提示）确认「正常空小节」，而不是要求整节可见。
    await expect(page.getByTestId('inbox-section-deployments')).toBeAttached({ timeout: 15_000 });
    await expect
      .poll(async () => (await readInboxState(page)).emptyHint, { timeout: 15_000 })
      .toBe(true);
    const state = await readInboxState(page);
    test
      .info()
      .annotations.push({
        type: 'R23-B-measured-empty-control',
        description: JSON.stringify(state),
      });
    console.log(`[R23-B] inbox 正例控制组: ${JSON.stringify(state)}`);
    expect(state.sectionErrors).toBe(0);
    expect(state.emptyHint).toBe(true);
    expect(state.rows).toBe(0);
  });
});
