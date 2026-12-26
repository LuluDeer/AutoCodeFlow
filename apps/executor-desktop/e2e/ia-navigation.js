'use strict';

/**
 * R29–R33 新 IA 的统一导航入口（e2e 共用）。
 *
 * 旧 IA 的 #workbench-tab 在工作台/设置模式下不渲染（工作台由 ModeSwitch 承担，
 * 设置页是独立工作区）；#history-tab/#config-tab 等只在执行器侧栏
 * （status/logs/history/apps/console）渲染。命令中心的静态导航项
 * `[data-testid="cc-entry-nav-<tab>"]` 在全部模式下都存在，点击后走
 * App.selectTab，是旧 `#<tab>-tab` 点击的等价真 UI 路径，且不依赖任何中文文案。
 */
const { expect } = require('@playwright/test');

const TAB_PANEL = {
  workbench: 'workbench-panel',
  status: 'status-panel',
  logs: 'logs-panel',
  history: 'history-panel',
  apps: 'apps-panel',
  console: 'console-panel',
  config: 'config-panel',
};

/** 切到指定页签；已在目标页签时直接返回，避免重复打开命令中心。 */
async function switchToTab(win, tab) {
  const panelId = TAB_PANEL[tab];
  if (!panelId) throw new Error(`未知页签: ${tab}`);
  const target = win.locator(`#${panelId}`);
  // ShellContent 常驻各页签。DOMContentLoaded 时可能还在等配置和 App 模块，
  // 此时既不能判定当前页签，也不能向尚未注册快捷键的窗口发 Ctrl+K。
  await expect(target).toBeAttached({ timeout: 15_000 });
  if (await target.isVisible()) return target;
  if (await win.locator('#workbench-panel').isVisible()) {
    await win.getByTestId('wb-command-palette').click({ timeout: 15_000 });
  } else {
    await win.keyboard.press('Control+k');
  }
  const entry = win.locator(`[data-testid="cc-entry-nav-${tab}"]`);
  await expect(entry).toBeVisible({ timeout: 15_000 });
  await entry.click();
  await expect(target).toBeVisible({ timeout: 15_000 });
  return target;
}

/** 工作台模式入口：当前 IA 默认即工作台，否则经命令中心导航。 */
async function ensureWorkbench(win) {
  return switchToTab(win, 'workbench');
}

/** 状态页锚点：替代已移除的 .hero-card，钉住真实状态页内容而非仅窗口存在。 */
async function expectStatusPage(win, timeout = 15_000) {
  await expect(win.locator('#status-panel')).toBeVisible({ timeout });
  const page = win.locator('[data-testid="overview-page"]');
  await expect(page).toBeVisible({ timeout });
  await expect(page.locator('[data-testid="overview-status-belt"]')).toBeVisible({ timeout });
  await expect(page.locator('[data-testid="overview-log-tail"]')).toBeVisible({ timeout });
  await expect(win.locator('[role="tab"]').first()).toBeAttached({ timeout });
}

module.exports = { switchToTab, ensureWorkbench, expectStatusPage };
