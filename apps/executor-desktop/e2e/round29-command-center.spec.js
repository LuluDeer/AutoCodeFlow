'use strict';

require('./electron-win-cleanup').installWinCleanupHooks();

/**
 * R29 真 Electron e2e：命令中心正文检索（R25/R26）→ 命中高亮 → 点击带入对话查找（R28）。
 *
 * localAgent:searchSessions 桥返回命中（stub 夹具）：cc-snippet-hit 高亮，
 * 点击后对话查找条自动打开、带入 query 并定位到真实命中。
 * 边界（已上报）：preload 的 listSessions 摘要不投影 transcript，真机本地兜底不可达；
 * assistant receipt 摘要暂不套 FindScope，故命中放在 user 文本以保证计数与 mark 一致。
 */

const { test, expect } = require('@playwright/test');
const { launchRound29, makeSession, readRec, NOW } = require('./round29-fixtures');

function conversationSession(extra = {}) {
  return makeSession({
    status: 'succeeded',
    approvals: [],
    steps: [
      { seq: 1, kind: 'user', summary: '请定位 needle 日志中的关键词', timestamp: NOW },
      { seq: 2, kind: 'assistant', summary: '第一处出现在配置中', timestamp: NOW, stepId: 'qa-a1' },
      { seq: 3, kind: 'assistant', summary: '第二处出现在日志中', timestamp: NOW, stepId: 'qa-a2' },
      { seq: 4, kind: 'user', summary: '再确认一下 needle 的位置', timestamp: NOW },
      { seq: 5, kind: 'assistant', summary: '已确认位置', timestamp: NOW, stepId: 'qa-a3' },
    ],
    ...extra,
  });
}

async function openCommandCenter(ctx) {
  const { panel, win } = ctx;
  await panel.locator('[data-testid="wb-command-palette"]').click();
  // 工作台里还有一个 hidden 的筛选面板也是 role=dialog；用可访问名锁定命令中心。
  const dialog = win.getByRole('dialog', { name: /快捷命令面板|Command Palette/ });
  await expect(dialog).toBeVisible({ timeout: 10000 });
  const input = dialog.locator('input[type="text"]').first();
  await expect(input).toBeVisible();
  return { dialog, input };
}

test.describe('R29 真 Electron：命令中心正文检索 → 对话查找', () => {
  test.setTimeout(150_000);

  test('桥搜索命中：cc-snippet-hit 高亮，点击后自动打开对话查找并回环导航', async () => {
    const session = conversationSession({ title: '日志排查' });
    const ctx = await launchRound29({
      sessions: [session],
      searchHits: [{
        sessionId: session.id,
        title: session.title,
        snippet: '…第一处 needle 出现在配置中…',
      }],
    });
    try {
      const { panel, win, app } = ctx;
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15000 });

      const { dialog, input } = await openCommandCenter(ctx);
      await input.fill('needle');

      // Radix Dialog portal 挂在 body 下，不在 #workbench-panel 内，用 window 作用域取。
      const entry = win.locator('[data-testid="cc-entry-transcript:qa-ia-session"]');
      await expect(entry).toBeVisible({ timeout: 10000 });
      await expect(entry.locator('[data-testid="cc-snippet-hit"]')).toHaveCount(1);
      await expect(entry.locator('[data-testid="cc-snippet-hit"]')).toHaveText('needle');
      await expect(entry).toContainText('日志排查');
      await expect.poll(async () => (await readRec(app)).searchCalls).toContain('needle');

      // 点击命中：关闭命令中心，对话查找条自动带 query 打开并显示 2 处命中。
      // 注：命中放在 user 消息（receipt 摘要不参与 FindScope 高亮，已单独上报缺口）。
      await entry.click();
      await expect(dialog).toHaveCount(0);
      const bar = panel.locator('[data-testid="wb-conversation-find"]');
      await expect(bar).toBeVisible({ timeout: 10000 });
      const findInput = panel.locator('[data-testid="wb-conversation-find-input"]');
      await expect(findInput).toHaveValue('needle');
      await expect(findInput).toBeFocused();
      await expect(panel.locator('[data-testid="wb-conversation-find-count"]')).toHaveText('1/2');
      await expect(panel.locator('[data-testid="wb-conversation-find-hit"]')).toHaveCount(2);
      await expect(panel.locator('[data-testid="wb-conversation-find-hit"][data-current="true"]')).toHaveCount(1);

      // 下一处 / 上一处回环。
      await panel.locator('[data-testid="wb-conversation-find-next"]').click();
      await expect(panel.locator('[data-testid="wb-conversation-find-count"]')).toHaveText('2/2');
      await panel.locator('[data-testid="wb-conversation-find-next"]').click();
      await expect(panel.locator('[data-testid="wb-conversation-find-count"]')).toHaveText('1/2');
      await panel.locator('[data-testid="wb-conversation-find-prev"]').click();
      await expect(panel.locator('[data-testid="wb-conversation-find-count"]')).toHaveText('2/2');

      // 关闭按钮收起查找条，正文高亮清除。
      await panel.locator('[data-testid="wb-conversation-find-close"]').click();
      await expect(bar).toHaveCount(0);
      await expect(panel.locator('[data-testid="wb-conversation-find-hit"]')).toHaveCount(0);

      // 同一会话内 Ctrl+F 仍可手动打开查找条（原有入口未回归；关闭保留上次 query）。
      await win.keyboard.press('Control+f');
      await expect(bar).toBeVisible();
      await expect(panel.locator('[data-testid="wb-conversation-find-input"]')).toHaveValue('needle');
      await expect(panel.locator('[data-testid="wb-conversation-find-count"]')).toHaveText('1/2');
      await win.keyboard.press('Escape');
      await expect(bar).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });
});
