'use strict';

require('./electron-win-cleanup').installWinCleanupHooks();

/**
 * R29 真 Electron e2e：会话归档管理（R26）+ 顶栏帮助/快捷键（R28）。
 *
 * 归档：行菜单归档 → 归档视图/搜索/多选恢复 → 回到全部视图；断言过桥载荷。
 * 帮助：菜单列出真实快捷键 → 点击「打开命令中心」动作真的打开命令面板。
 */

const { test, expect } = require('@playwright/test');
const { launchRound29, makeSession, waitForCalls } = require('./round29-fixtures');

test.describe('R29 真 Electron：归档管理 + 顶栏帮助', () => {
  test.setTimeout(150_000);

  test('会话归档：行菜单归档 → 归档视图搜索/恢复 → 回到全部视图', async () => {
    const session = makeSession({ title: '待归档会话' });
    const ctx = await launchRound29({ sessions: [session] });
    try {
      const { panel, app } = ctx;
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15000 });
      const row = panel.locator('.wb-session-row[data-session-id="qa-ia-session"]');
      await expect(row).toHaveCount(1, { timeout: 15000 });

      await row.hover();
      await row.locator('.wb-row-menu summary').click();
      await expect(row.locator('.wb-row-menu-list')).toBeVisible();
      await row.locator('.wb-row-menu-list').getByRole('button', { name: '归档会话', exact: true }).click();

      let calls = await waitForCalls(app, 'archiveCalls', 1);
      expect(calls[0]).toEqual({ id: session.id, archived: true });
      await expect(panel.locator('.wb-session-row[data-session-id="qa-ia-session"]')).toHaveCount(0, { timeout: 10000 });

      // 归档视图入口在筛选面板里（先展开漏斗），归档面板出现，含该会话。
      await panel.getByTestId('wb-workspace-filter').click();
      await expect(panel.getByTestId('wb-filter-panel')).toBeVisible();
      const archivedView = panel.locator('[data-testid="wb-rail-view-archived"]');
      await expect(archivedView).toBeVisible({ timeout: 15000 });
      await archivedView.click();
      await expect(archivedView).toHaveAttribute('aria-pressed', 'true');
      const archivePanel = panel.locator('[data-testid="wb-rail-archive-panel"]');
      await expect(archivePanel).toBeVisible();
      const archivedRow = archivePanel.locator('li[data-session-id="qa-ia-session"]');
      await expect(archivedRow).toBeVisible();
      await expect(archivedRow).toContainText('待归档会话');

      const search = archivePanel.locator('[data-testid="wb-rail-archive-search"]');
      await search.fill('zzz-no-such-archive');
      await expect(archivePanel.locator('[data-testid="wb-rail-archive-empty"]')).toBeVisible();
      await search.fill('');
      await expect(archivedRow).toBeVisible();

      await archivedRow.locator('input[type="checkbox"]').check();
      await archivePanel.locator('[data-testid="wb-rail-archive-restore-selected"]').click();
      calls = await waitForCalls(app, 'archiveCalls', 2);
      expect(calls[1]).toEqual({ id: session.id, archived: false });
      await expect(archivePanel.locator('[data-testid="wb-rail-archive-empty"]')).toBeVisible({ timeout: 10000 });

      // 点归档面板（筛选区外）会收起筛选面板，切回全部视图前需重新展开。
      await panel.getByTestId('wb-workspace-filter').click();
      await expect(panel.getByTestId('wb-filter-panel')).toBeVisible();
      await panel.locator('[data-testid="wb-rail-view-all"]').click();
      await expect(panel.locator('.wb-session-row[data-session-id="qa-ia-session"]')).toHaveCount(1, { timeout: 10000 });
    } finally {
      await ctx.close();
    }
  });

  test('顶栏帮助：快捷键清单可见，动作项真实打开命令中心', async () => {
    const ctx = await launchRound29({ sessions: [makeSession()] });
    try {
      const { panel, win } = ctx;
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15000 });
      const trigger = panel.locator('[data-testid="wb-header-help"]');
      await trigger.click();
      const menu = panel.locator('[data-testid="wb-header-help-menu"]');
      await expect(menu).toBeVisible({ timeout: 10000 });
      await expect(menu.locator('[data-testid="wb-header-help-shortcut-conversation-find"]')).toBeVisible();
      await expect(menu.locator('[data-testid="wb-header-help-shortcut-conversation-find"]')).toContainText('F');
      await expect(menu.locator('[data-testid="wb-header-help-shortcut-palette"]')).toBeVisible();
      await expect(menu.locator('[data-testid="wb-header-help-note"]')).toBeVisible();

      await menu.locator('[data-testid="wb-header-help-open-palette"]').click();
      await expect(menu).toHaveCount(0);
      const dialog = win.getByRole('dialog', { name: /快捷命令面板|Command Palette/ });
      await expect(dialog).toBeVisible({ timeout: 10000 });
      await expect(dialog.locator('input[type="text"]').first()).toBeVisible();
      await win.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });
});
