'use strict';

require('./electron-win-cleanup').installWinCleanupHooks();

/**
 * R29 真 Electron e2e：消息队列（R22 队列重排 / 暂停）。
 *
 * 覆盖真实工作台 UI → controller → localStorage → IPC 全链路：
 *   运行中 Enter 入队 → 上移/下移重排 → 暂停自动续跑（状态转移不发送）
 *   → 恢复后按重排顺序自动发队首 → 队首「立即发送」清空队列。
 * 所有载荷由 main 进程 stub 记录后经 app.evaluate 读取，断言真实过桥内容。
 */

const { test, expect } = require('@playwright/test');
const {
  launchRound29,
  makeSession,
  readRec,
  pushLocalAgentEvent,
  NOW,
} = require('./round29-fixtures');

const QUEUE_KEY = 'localwb.v1.message-queue';
const PAUSED_KEY = 'localwb.v1.message-queue.paused';

test.describe('R29 真 Electron：消息队列重排 / 暂停', () => {
  test.setTimeout(150_000);

  test('运行中入队 → 重排 → 暂停阻断自动续跑 → 恢复后按新顺序发送', async () => {
    const session = makeSession({
      status: 'running',
      approvals: [],
      steps: [
        { seq: 1, kind: 'user', summary: '持续执行任务', timestamp: NOW },
        { seq: 2, kind: 'assistant', summary: '阶段性结果', timestamp: NOW, stepId: 'qa-step-2' },
      ],
    });
    const ctx = await launchRound29({ sessions: [session], sendStatus: 'running' });
    try {
      const { panel, win, app } = ctx;
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15000 });
      const input = panel.locator('.wb-composer-input');
      await expect(input).toBeVisible({ timeout: 15000 });

      // 运行中按 Enter 不直接发消息，而是入队（composer 清空，面板出现）。
      await input.fill('排队消息 A');
      await input.press('Enter');
      await expect(panel.getByTestId('wb-queue-item')).toHaveCount(1, { timeout: 10000 });
      await expect(panel.getByTestId('wb-message-queue')).toBeVisible();
      await expect(input).toHaveValue('');

      await input.fill('排队消息 B');
      await input.press('Enter');
      await expect(panel.getByTestId('wb-queue-item')).toHaveCount(2);
      await expect(panel.getByTestId('wb-queue-count')).toContainText('2');

      const items = panel.getByTestId('wb-queue-item');
      expect(await items.nth(0).innerText()).toContain('排队消息 A');
      expect(await items.nth(1).innerText()).toContain('排队消息 B');

      // 下移队首 → 顺序翻转；队首「立即发送」仅对第一位可用。
      await items.nth(0).getByTestId('wb-queue-down').click();
      await expect.poll(async () => await items.nth(0).innerText()).toContain('排队消息 B');
      expect(await items.nth(1).innerText()).toContain('排队消息 A');
      await expect(items.nth(0).getByTestId('wb-queue-send')).toBeEnabled();
      await expect(items.nth(1).getByTestId('wb-queue-send')).toBeDisabled();

      // 暂停：aria-pressed + 可见提示 + localStorage 持久化（顺序也落盘）。
      const pauseToggle = panel.getByTestId('wb-queue-pause-toggle');
      await pauseToggle.click();
      await expect(pauseToggle).toHaveAttribute('aria-pressed', 'true');
      await expect(panel.getByTestId('wb-queue-paused-hint')).toBeVisible();
      const paused = await win.evaluate((key) => JSON.parse(localStorage.getItem(key) || '{}'), PAUSED_KEY);
      expect(paused[session.id]).toBe(true);
      const persisted = await win.evaluate((key) => JSON.parse(localStorage.getItem(key) || '{}'), QUEUE_KEY);
      expect((persisted[session.id] || []).map((item) => item.text)).toEqual(['排队消息 B', '排队消息 A']);

      // 推一条真实形状的会话状态事件：running → succeeded。
      // 暂停期间即使出现「活跃→succeeded」也不得自动发送。
      await pushLocalAgentEvent(app, {
        sessionId: session.id,
        type: 'status',
        session: { ...session, status: 'succeeded', updatedAt: NOW },
      });
      await expect(panel.getByTestId('wb-result-actions')).toBeVisible({ timeout: 10000 });
      await win.waitForTimeout(400);
      let rec = await readRec(app);
      expect(rec.sendCalls).toHaveLength(0);
      await expect(panel.getByTestId('wb-queue-item')).toHaveCount(2);

      // 恢复：挂起的待续跑立即按新队首发送 B；队列剩 A。
      await pauseToggle.click();
      await expect(pauseToggle).toHaveAttribute('aria-pressed', 'false');
      await expect.poll(async () => (await readRec(app)).sendCalls.length, { timeout: 10000 }).toBe(1);
      await expect(panel.getByTestId('wb-queue-item')).toHaveCount(1);
      rec = await readRec(app);
      expect(rec.sendCalls[0]).toMatchObject({ id: session.id, message: '排队消息 B' });
      expect(await panel.getByTestId('wb-queue-item').innerText()).toContain('排队消息 A');
      const pausedAfter = await win.evaluate((key) => JSON.parse(localStorage.getItem(key) || '{}'), PAUSED_KEY);
      expect(pausedAfter[session.id]).toBeUndefined();

      // 队首「立即发送」：真实 sendMessage 载荷为 A，队列清空。
      await panel.getByTestId('wb-queue-item').getByTestId('wb-queue-send').click();
      await expect(panel.getByTestId('wb-message-queue')).toHaveCount(0, { timeout: 10000 });
      await expect.poll(async () => (await readRec(app)).sendCalls.length).toBe(2);
      rec = await readRec(app);
      expect(rec.sendCalls[1]).toMatchObject({ id: session.id, message: '排队消息 A' });
      const after = await win.evaluate((key) => JSON.parse(localStorage.getItem(key) || '{}'), QUEUE_KEY);
      expect(after[session.id] || []).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
});
