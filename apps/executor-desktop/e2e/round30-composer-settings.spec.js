'use strict';

require('./electron-win-cleanup').installWinCleanupHooks();

/**
 * R30 真 Electron e2e：Slash 模板插入 / /clear 清正文 + chips；
 * 设置页即时保存失败 → 错误条 → 重试真实写盘。
 *
 * 走真实 preload 桥 + 主进程 IPC 边界 stub（config:save 一次失败预算）。
 */

const { test, expect } = require('@playwright/test');
const {
  launchRound30,
  makeRound30Session,
  readRec,
  waitForRecLen,
  openSettingsTab,
} = require('./round30-fixtures');

const PLAN_TEMPLATE = '请先分析需求并制定分步执行计划，待我确认后再开始修改：';
const DIFF_TEMPLATE = '请总结当前工作区的变更内容、影响范围与潜在风险。';

function baseSpec(extra = {}) {
  return {
    sessions: [makeRound30Session()],
    config: {
      agentPermissionProfile: 'standard',
      agentCodeExecution: 'sandbox',
      uiLanguage: 'zh',
      gitWriteEnabled: true,
      notifyEnabled: true,
    },
    recentWorkspaces: ['/tmp/qa-r30-ws'],
    workspaceFiles: ['README.md', 'src/main.ts'],
    dirEntries: {
      '': [
        { name: 'src', path: 'src', type: 'dir' },
        { name: 'README.md', path: 'README.md', type: 'file', size: 64 },
      ],
      src: [{ name: 'main.ts', path: 'src/main.ts', type: 'file', size: 32 }],
    },
    gitStatus: { isGitRepo: false, branch: '', dirtyCount: 0, entries: [] },
    fileContents: { 'README.md': '# R30 QA workspace\n' },
    ...extra,
  };
}

test.describe('R30 真 Electron：Composer slash / 设置即时保存', () => {
  test.setTimeout(150_000);

  test('输入 /pl → 面板过滤 → 选 /plan 插入模板；选文件 chip 后 /clear 清空正文与 chip；工具栏也能插', async () => {
    const ctx = await launchRound30(baseSpec());
    try {
      const { panel } = ctx;
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15000 });

      const input = panel.locator('textarea.wb-composer-input');
      await expect(input).toBeVisible({ timeout: 10000 });
      await input.fill('/pl');

      const popover = panel.locator('[data-testid="wb-slash-popover"]');
      await expect(popover).toBeVisible({ timeout: 10000 });
      const plan = popover.locator('[role="option"][data-command="/plan"]');
      await expect(plan).toBeVisible();
      // 过滤：/pl 只命中 /plan，不显示其它命令。
      await expect(popover.locator('[role="option"]')).toHaveCount(1);
      await expect(popover.locator('[role="option"][data-command="/review"]')).toHaveCount(0);
      await expect(plan).toHaveAttribute('aria-selected', 'true');

      await plan.click();
      await expect(popover).toHaveCount(0);
      await expect(input).toHaveValue(PLAN_TEMPLATE);

      // 文件 picker 勾选 README.md → chip 出现（selectedPaths 与正文独立）。
      await panel.locator('[data-testid="wb-add-file"]').click();
      const picker = panel.locator('[data-testid="wb-file-picker"]');
      await expect(picker).toBeVisible({ timeout: 10000 });
      await picker.locator('input[type="checkbox"][aria-label="README.md"]').check();
      await expect(panel.locator('.wb-file-chip')).toHaveCount(1, { timeout: 10000 });
      await panel.locator('[data-testid="wb-add-file"]').click();
      await expect(picker).toHaveCount(0);

      // /clear：清空正文 + 清掉 chip（chips 来自 picker 选择）。
      await input.fill('/clear');
      await expect(popover).toBeVisible({ timeout: 10000 });
      await popover.locator('[role="option"][data-command="/clear"]').click();
      await expect(input).toHaveValue('');
      await expect(panel.locator('.wb-file-chip')).toHaveCount(0, { timeout: 10000 });

      // 工具栏按钮（空输入）也能打开 slash 面板并插入模板。
      await panel.locator('[data-testid="wb-slash-trigger"]').click();
      await expect(popover).toBeVisible({ timeout: 10000 });
      await popover.locator('[role="option"][data-command="/diff"]').click();
      await expect(input).toHaveValue(DIFF_TEMPLATE);
      await expect(popover).toHaveCount(0);

      // 没有意外发送：composer 只是正文编辑，不产生 sendMessage 载荷。
      const rec = await readRec(ctx.app);
      expect(rec.sendCalls.length).toBe(0);
    } finally {
      await ctx.close();
    }
  });

  test('设置页即时保存失败：错误条 + 回滚开关；点重试后 saveConfig 真过桥、错误清除、状态落盘', async () => {
    const ctx = await launchRound30(baseSpec({
      configSaveFailures: 1,
      configSaveError: 'EACCES: disk write rejected (r30 stub)',
    }));
    try {
      const { win, app } = ctx;
      await expect(ctx.panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15000 });
      const settings = await openSettingsTab(ctx);
      const sw = settings.locator('[data-testid="cfg-git-write-enabled"]');
      await expect(sw).toBeVisible({ timeout: 15000 });
      await expect(sw).toBeChecked();

      // 第一次写盘被 stub 拒绝 → 错误条 + 字段回滚到已落盘基线。
      await sw.click();
      await waitForRecLen(app, 'configSaveCalls', 1);
      let calls = (await readRec(app)).configSaveCalls;
      expect(calls[0].gitWriteEnabled).toBe(false);

      const errorBox = settings.locator('[data-testid="cfg-instant-save-error"]');
      await expect(errorBox).toBeVisible({ timeout: 10000 });
      await expect(errorBox).toContainText('EACCES: disk write rejected (r30 stub)');
      await expect(sw).toBeChecked();

      // 重试：再次真实调用 config:save，成功后错误条消失、开关保持新值。
      const retry = errorBox.locator('button');
      await expect(retry).toBeVisible();
      await retry.click();
      await waitForRecLen(app, 'configSaveCalls', 2);
      calls = (await readRec(app)).configSaveCalls;
      expect(calls[1].gitWriteEnabled).toBe(false);
      await expect(errorBox).toHaveCount(0, { timeout: 10000 });
      await expect(sw).not.toBeChecked();
      const rec = await readRec(app);
      expect(rec.config).not.toBeNull();
      expect(rec.config.gitWriteEnabled).toBe(false);
      // 失败那次不得推进基线：两次载荷里该键都是新值 false，且只成功写盘一次。
      expect(calls.every((c) => c.gitWriteEnabled === false)).toBe(true);
    } finally {
      await ctx.close();
    }
  });
});
