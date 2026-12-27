'use strict';

require('./electron-win-cleanup').installWinCleanupHooks();

/**
 * R30 真 Electron e2e：Plan 批准携带计划正文（injectedMessages）+ 对话查找对
 * assistant receipt 也渲染高亮（计数 / 高亮 / 回环一致）。
 *
 * 断言读真实过桥载荷（globalThis.__r30.sendCalls）与 DOM data-testid，不依赖中文文案。
 */

const { test, expect } = require('@playwright/test');
const {
  launchRound30,
  makeRound30Session,
  readRec,
  waitForRecLen,
  NOW,
} = require('./round30-fixtures');

const PLAN_APPROVAL_KEY = 'acf.localAgent.planApprovals.v1';
const PLAN_DETAIL = '1. [ ] 读取配置\n2. [ ] 修改配置\n3. [ ] 验证结果';

function baseSpec(session, extra = {}) {
  return {
    sessions: [session],
    config: { agentPermissionProfile: 'standard', agentCodeExecution: 'sandbox', uiLanguage: 'zh', gitWriteEnabled: true },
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
    ...extra,
  };
}

test.describe('R30 真 Electron：Plan 上下文 / receipt FindScope', () => {
  test.setTimeout(150_000);

  test('Plan 批准：injectedMessages 带计划正文，可见 user 消息仍是固定批准文本，localStorage 记已批准', async () => {
    const session = makeRound30Session({
      status: 'succeeded',
      permissionMode: 'plan',
      approvals: [],
      steps: [
        { seq: 1, kind: 'user', summary: '帮我制定计划', timestamp: NOW },
        { seq: 2, kind: 'plan', summary: '计划', detail: PLAN_DETAIL, timestamp: NOW },
      ],
    });
    const ctx = await launchRound30(baseSpec(session, { sendStatus: 'running' }));
    try {
      const { panel, win, app } = ctx;
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15000 });
      // Wave 57：可解析步骤的 plan 走结构化审批卡（按步勾选 + SHA-256 planDigest）。
      const card = panel.locator('[data-testid="wb-structured-plan-exit"]');
      await expect(card).toBeVisible({ timeout: 15000 });
      await expect(card.locator('[data-testid="wb-plan-exit-step"]').filter({ hasText: '验证结果' })).toBeVisible();

      await card.locator('[data-testid="wb-plan-exit-approve"]').click();
      await expect(card).toHaveCount(0, { timeout: 10000 });

      const scoped = await waitForRecLen(app, 'scopedPlanCalls', 1);
      expect(scoped[0]).toMatchObject({ sessionId: session.id, targetMode: 'guarded' });
      expect(scoped[0].planDigest).toMatch(/^[0-9a-f]{64}$/);
      const sends = await waitForRecLen(app, 'sendCalls', 1);
      const sent = sends[0];
      expect(sent.id).toBe(session.id);
      expect(sent.message).toBe('已批准，请按计划执行');
      expect(sent.message).not.toContain('读取配置');
      expect(Array.isArray(sent.injectedMessages)).toBe(true);
      const injected = sent.injectedMessages.join('\n');
      expect(injected).toContain('读取配置');
      expect(injected).toContain('修改配置');
      expect(injected).toContain('验证结果');

      const marks = await win.evaluate((key) => JSON.parse(localStorage.getItem(key) || '{}'), PLAN_APPROVAL_KEY);
      expect(Array.isArray(marks[session.id])).toBe(true);
      expect(marks[session.id].length).toBe(1);
      expect(marks[session.id][0]).toMatch(/^plan-/);
    } finally {
      await ctx.close();
    }
  });

  test('对话查找：user 文本 + assistant receipt 混合计数，下一处/上一处回环，receipt 内出现高亮 mark', async () => {
    const session = makeRound30Session({
      status: 'succeeded',
      approvals: [],
      steps: [
        { seq: 1, kind: 'user', summary: '请定位 needle 日志中的关键词', timestamp: NOW },
        {
          seq: 2,
          kind: 'assistant',
          summary: '第一处 needle 出现在配置中，第二处 needle 出现在日志中',
          timestamp: NOW,
          stepId: 'qa-a1',
        },
        { seq: 3, kind: 'assistant', summary: '已确认 needle 位置', timestamp: NOW, stepId: 'qa-a2' },
      ],
    });
    const ctx = await launchRound30(baseSpec(session));
    try {
      const { panel, win } = ctx;
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15000 });
      await expect(panel.locator('[data-testid="wb-msg-receipt"]')).toHaveCount(2, { timeout: 15000 });

      // Ctrl+F 由 .wb-conversation-wrap 的 onKeyDown 处理：先让焦点落在对话区内。
      await panel.locator('[data-testid="wb-msg-receipt"]').first().click();
      await win.keyboard.press('Control+f');
      const bar = panel.locator('[data-testid="wb-conversation-find"]');
      await expect(bar).toBeVisible({ timeout: 10000 });
      const input = panel.locator('[data-testid="wb-conversation-find-input"]');
      await expect(input).toBeFocused();
      await input.fill('needle');

      // 计数 4 = user 1 + receipt 2 + receipt 1；全部命中都渲染 mark。
      await expect(panel.locator('[data-testid="wb-conversation-find-count"]')).toHaveText('1/4', { timeout: 10000 });
      await expect(panel.locator('[data-testid="wb-conversation-find-hit"]')).toHaveCount(4);
      const receiptHits = panel.locator('[data-testid="wb-msg-receipt"] [data-testid="wb-conversation-find-hit"]');
      await expect(receiptHits).toHaveCount(3);

      // 下一处进入 receipt 摘要：current 高亮落在 receipt 内。
      await panel.locator('[data-testid="wb-conversation-find-next"]').click();
      await expect(panel.locator('[data-testid="wb-conversation-find-count"]')).toHaveText('2/4');
      await expect(
        panel.locator('[data-testid="wb-msg-receipt"] [data-testid="wb-conversation-find-hit"][data-current="true"]'),
      ).toHaveCount(1);

      // 回环：next 到 4/4，再 next 回 1/4；prev 回 4/4。
      await panel.locator('[data-testid="wb-conversation-find-next"]').click();
      await expect(panel.locator('[data-testid="wb-conversation-find-count"]')).toHaveText('3/4');
      await panel.locator('[data-testid="wb-conversation-find-next"]').click();
      await expect(panel.locator('[data-testid="wb-conversation-find-count"]')).toHaveText('4/4');
      await panel.locator('[data-testid="wb-conversation-find-next"]').click();
      await expect(panel.locator('[data-testid="wb-conversation-find-count"]')).toHaveText('1/4');
      await panel.locator('[data-testid="wb-conversation-find-prev"]').click();
      await expect(panel.locator('[data-testid="wb-conversation-find-count"]')).toHaveText('4/4');

      // 无命中：命中 mark 清空、上一处/下一处禁用、计数不再是 n/m 分数（本地化空态文案）。
      await input.fill('zzz-r30-no-match');
      await expect(panel.locator('[data-testid="wb-conversation-find-hit"]')).toHaveCount(0);
      await expect(panel.locator('[data-testid="wb-conversation-find-prev"]')).toBeDisabled();
      await expect(panel.locator('[data-testid="wb-conversation-find-next"]')).toBeDisabled();
      const emptyCount = ((await panel.locator('[data-testid="wb-conversation-find-count"]').textContent()) || '').trim();
      expect(emptyCount.length).toBeGreaterThan(0);
      expect(emptyCount).not.toMatch(/\d+\s*\/\s*\d+/);

      // 恢复命中后关闭查找条：mark 清空。
      await input.fill('needle');
      await expect(panel.locator('[data-testid="wb-conversation-find-count"]')).toHaveText('1/4');
      await panel.locator('[data-testid="wb-conversation-find-close"]').click();
      await expect(bar).toHaveCount(0);
      await expect(panel.locator('[data-testid="wb-conversation-find-hit"]')).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });
});
