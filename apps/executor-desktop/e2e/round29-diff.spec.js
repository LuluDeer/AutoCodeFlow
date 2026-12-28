'use strict';

require('./electron-win-cleanup').installWinCleanupHooks();

/**
 * R29 真 Electron e2e：Inspector 文件 → Diff 并排视图（R22）+ Diff 内查找（R14）。
 *
 * 夹具 steps 带 toolPart.diff；从工作台真实点开 Inspector → 文件 → Diff，
 * 验证并排切换/持久化、左右单元格配对、Ctrl+F 打开查找、大小写不敏感计数、
 * 下一处/上一处/Enter/Shift+Enter 回环、无命中禁用、Esc 关闭与切回统一视图。
 */

const { test, expect } = require('@playwright/test');
const { launchRound29, makeSession, NOW } = require('./round29-fixtures');

const DIFF = [
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -1,4 +1,5 @@',
  ' const alpha = 1;',
  '-const needle = "old-value";',
  '+const needle = "new-value";',
  ' export function run() {',
  '+  return needle;',
  ' }',
].join('\n');

test.describe('R29 真 Electron：Diff 并排 + 查找', () => {
  test.setTimeout(150_000);

  test('Inspector → 文件 → Diff：并排视图、查找计数/回环、无命中与关闭', async () => {
    const session = makeSession({
      status: 'succeeded',
      approvals: [],
      steps: [
        { seq: 1, kind: 'user', summary: '更新 src/app.ts', timestamp: NOW },
        {
          seq: 2,
          kind: 'tool',
          summary: '写入 src/app.ts',
          timestamp: NOW,
          toolPart: {
            tool: 'local.write',
            status: 'ok',
            // 真机 preload 不投影 toolPart.diff；真实会话经 change.before/after 生成 unified diff。
            // 这里两份来源给出相同的 +2/-1 与 3 处 needle，断言不依赖哪条来源生效。
            change: {
              path: 'src/app.ts',
              before: 'const needle = "old-value";',
              after: 'const needle = "new-value";\nconst again = needle;',
            },
            diff: DIFF,
          },
        },
        { seq: 3, kind: 'assistant', summary: '已更新 src/app.ts', timestamp: NOW, stepId: 'qa-step-3' },
      ],
    });
    const ctx = await launchRound29({ sessions: [session] });
    try {
      const { panel, win } = ctx;
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15000 });

      await panel.locator('[data-testid="wb-inspector-toggle"]').click();
      const inspector = panel.locator('[data-testid="wb-inspector"]');
      await expect(inspector).toBeVisible({ timeout: 10000 });
      await inspector.locator('[data-testid="wb-inspector-tab-files"]').click();
      await inspector.locator('[data-testid="inspector-files-view-diff"]').click();

      const pane = panel.locator('[data-testid="diff-preview-pane"]');
      await expect(pane).toBeVisible({ timeout: 10000 });
      await expect(panel.locator('[data-testid="diff-preview-summary"]')).toContainText('共修改 1 个文件');
      await expect(panel.locator('[data-testid="diff-total-added"]')).toHaveText('+2');
      await expect(panel.locator('[data-testid="diff-total-removed"]')).toHaveText('-1');

      // 默认统一视图 → 切并排，落 localStorage。
      await expect(panel.locator('[data-testid="diff-view-unified"]')).toHaveAttribute('aria-pressed', 'true');
      await panel.locator('[data-testid="diff-view-split"]').click();
      await expect(panel.locator('[data-testid="diff-view-split"]')).toHaveAttribute('aria-pressed', 'true');
      await expect(panel.locator('[data-testid="diff-split-view"]')).toBeVisible();
      await expect.poll(async () => await win.evaluate(() => localStorage.getItem('localwb.diff.view.v1'))).toBe('split');

      // 左右两栏：同一条目存在 del 对 add 的配对行。
      const rowKinds = await panel.locator('[data-testid="diff-split-row"]').evaluateAll((rows) => rows.map((row) => [
        row.querySelector('[data-testid="diff-split-left"]')?.getAttribute('data-kind') ?? null,
        row.querySelector('[data-testid="diff-split-right"]')?.getAttribute('data-kind') ?? null,
      ]));
      expect(rowKinds).toContainEqual(['del', 'add']);

      // Ctrl+F（容器级处理）打开查找条并聚焦输入。
      await win.keyboard.press('Control+f');
      const bar = panel.locator('[data-testid="diff-find-bar"]');
      await expect(bar).toBeVisible();
      const findInput = panel.locator('[data-testid="diff-find-input"]');
      await expect(findInput).toBeFocused();

      // 大小写不敏感：NEEDLE 命中 3 处（-行 1 + 两处 +行），当前第 1 处高亮。
      await findInput.fill('NEEDLE');
      await expect(panel.locator('[data-testid="diff-find-count"]')).toHaveText('1/3');
      await expect(panel.locator('[data-testid="diff-find-hit"]')).toHaveCount(3);
      await expect(panel.locator('[data-testid="diff-find-hit"][data-current="true"]')).toHaveCount(1);

      await panel.locator('[data-testid="diff-find-next"]').click();
      await expect(panel.locator('[data-testid="diff-find-count"]')).toHaveText('2/3');
      await panel.locator('[data-testid="diff-find-prev"]').click();
      await expect(panel.locator('[data-testid="diff-find-count"]')).toHaveText('1/3');
      await findInput.press('Enter');
      await expect(panel.locator('[data-testid="diff-find-count"]')).toHaveText('2/3');
      await findInput.press('Shift+Enter');
      await expect(panel.locator('[data-testid="diff-find-count"]')).toHaveText('1/3');
      await panel.locator('[data-testid="diff-find-prev"]').click();
      await expect(panel.locator('[data-testid="diff-find-count"]')).toHaveText('3/3');

      // 无命中：0/0 + 上一处/下一处禁用。
      await findInput.fill('zzz-no-match-r29');
      await expect(panel.locator('[data-testid="diff-find-count"]')).toHaveText('0/0');
      await expect(panel.locator('[data-testid="diff-find-hit"]')).toHaveCount(0);
      await expect(panel.locator('[data-testid="diff-find-prev"]')).toBeDisabled();
      await expect(panel.locator('[data-testid="diff-find-next"]')).toBeDisabled();

      // 恢复命中后 Esc 关闭查找（并清除高亮）。
      await findInput.fill('needle');
      await expect(panel.locator('[data-testid="diff-find-count"]')).toHaveText('1/3');
      await findInput.press('Escape');
      await expect(bar).toHaveCount(0);
      await expect(panel.locator('[data-testid="diff-find-hit"]')).toHaveCount(0);

      // 切回统一视图：并排节点消失、持久化写回 unified。
      await panel.locator('[data-testid="diff-view-unified"]').click();
      await expect(panel.locator('[data-testid="diff-split-view"]')).toHaveCount(0);
      await expect(panel.locator('[data-testid="diff-view-unified"]')).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(async () => await win.evaluate(() => localStorage.getItem('localwb.diff.view.v1'))).toBe('unified');
    } finally {
      await ctx.close();
    }
  });
});
