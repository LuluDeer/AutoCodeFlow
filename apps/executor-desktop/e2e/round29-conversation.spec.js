'use strict';

require('./electron-win-cleanup').installWinCleanupHooks();

/**
 * R29 真 Electron e2e：审批 scope/reason（R22）、思考档位（R27）、
 * 消息级反馈（R25）、Plan 批准闭环（R24）。
 *
 * 所有断言都读真实过桥载荷（main stub 记录）或 localStorage 真实落盘，
 * 不使用组件内存替身。
 */

const { test, expect } = require('@playwright/test');
const { launchRound29, makeSession, readRec, waitForCalls, NOW } = require('./round29-fixtures');

const FEEDBACK_KEY = 'acf.localAgent.messageFeedback.v1';
const PLAN_APPROVAL_KEY = 'acf.localAgent.planApprovals.v1';

test.describe('R29 真 Electron：审批 / 思考档位 / 反馈 / Plan 批准', () => {
  test.setTimeout(150_000);

  test('审批卡：选择会话级 scope 批准 → 下一条填拒绝理由 → 载荷 scope/reason 原样过桥', async () => {
    const session = makeSession({
      status: 'waiting_approval',
      approvals: [
        {
          key: 'apr-qa-1', title: '执行本地脚本', detail: '将写入 report.md', tool: 'local.trialRun',
          status: 'pending', createdAt: NOW, scope: 'workspace', reason: '上次同类命令已获批准',
          optionIds: ['grant_once', 'grant_session', 'grant_workspace', 'deny'],
        },
        {
          key: 'apr-qa-2', title: '删除临时目录', detail: 'rm -rf /tmp/demo', tool: 'local.trialRun',
          status: 'pending', createdAt: NOW,
          optionIds: ['grant_once', 'grant_session', 'grant_workspace', 'deny'],
        },
      ],
    });
    const ctx = await launchRound29({ sessions: [session] });
    try {
      const { panel, app } = ctx;
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15000 });

      const card = panel.locator('[data-wb-approval-card]');
      await expect(card).toHaveCount(1, { timeout: 15000 });
      await expect(card).toContainText('执行本地脚本');

      // 3 个 scope 选项（once/session/workspace），选第二个「会话」。
      const options = card.locator('[data-wb-approval-row="decision"] button[aria-pressed]');
      await expect(options).toHaveCount(3);
      await options.nth(1).click();
      await expect(options.nth(1)).toHaveAttribute('aria-pressed', 'true');
      await expect(options.nth(0)).toHaveAttribute('aria-pressed', 'false');
      await card.locator('.wb-approval-grant-btn').click();

      let calls = await waitForCalls(app, 'decideCalls', 1);
      expect(calls[0]).toEqual({ id: session.id, key: 'apr-qa-1', decision: 'grant', scope: 'session' });
      expect(calls[0]).not.toHaveProperty('reason');

      // 第二条审批成为主卡：填拒绝理由后 Enter 提交。
      await expect(card).toHaveCount(1);
      await expect(card).toContainText('删除临时目录', { timeout: 10000 });
      const reasonInput = card.locator('[data-wb-approval-row="reason"] input');
      await expect(reasonInput).toBeVisible();
      await reasonInput.fill('命令会删除未确认的临时文件');
      await reasonInput.press('Enter');

      calls = await waitForCalls(app, 'decideCalls', 2);
      expect(calls[1]).toEqual({
        id: session.id,
        key: 'apr-qa-2',
        decision: 'deny',
        reason: '命令会删除未确认的临时文件',
      });
      await expect(panel.locator('[data-wb-approval-card]')).toHaveCount(0, { timeout: 10000 });
      expect((await readRec(app)).decideCalls).toHaveLength(2);
      await expect(panel.locator('[data-testid="wb-decided-approvals"]')).toBeVisible();
      await panel.locator('[data-testid="wb-decided-approvals"] summary').click();
      await expect(panel.locator('[data-testid="wb-decided-approvals"]')).toContainText('执行本地脚本');
      await expect(panel.locator('[data-testid="wb-decided-approvals"]')).toContainText('删除临时目录');
    } finally {
      await ctx.close();
    }
  });

  test('审批键盘：展开、复制与取消拒绝均不提交，恢复「仅本次」后授权只过桥一次', async () => {
    const approval = {
      key: 'apr-keyboard', title: '生成报告', detail: '命令：npm run report',
      tool: 'run_command', status: 'pending', createdAt: NOW,
      optionIds: ['grant_once', 'grant_session', 'grant_workspace', 'deny'],
    };
    const session = makeSession({
      status: 'waiting_approval', approvals: [approval],
      steps: [
        { seq: 1, kind: 'user', summary: '检查并生成报告', timestamp: NOW },
        { seq: 2, kind: 'tool', summary: '读取目录', timestamp: NOW, toolPart: { tool: 'local.list', status: 'ok' } },
        { seq: 3, kind: 'tool', summary: '读取配置', timestamp: NOW, toolPart: { tool: 'local.read', status: 'ok' } },
      ],
    });
    const ctx = await launchRound29({ sessions: [session] });
    try {
      const { panel, app } = ctx;
      const region = panel.getByTestId('timeline-approvals');
      const card = region.locator('[data-wb-approval-card]');
      await expect(card).toContainText(approval.title, { timeout: 15000 });
      const toggle = panel.getByTestId('wb-turn-activity-toggle');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await toggle.press('Enter');
      await expect(panel.getByTestId('wb-turn-activity-list')).toBeVisible();
      expect((await readRec(app)).decideCalls).toEqual([]);

      // 只截获此隔离进程的剪贴板写入，避免覆盖宿主剪贴板。
      await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('clipboard:write-text');
        ipcMain.handle('clipboard:write-text', (_event, text) => {
          globalThis.__r29.copied = text;
          return { ok: true };
        });
      });
      await card.locator('[data-wb-approval-row="meta"] button').press('Enter');
      await expect.poll(async () => (await readRec(app)).copied).toBe('npm run report');
      const details = card.locator('[data-wb-approval-row="decision"] button[aria-expanded]');
      await details.press('Enter');
      await expect(details).toHaveAttribute('aria-expanded', 'true');
      expect((await readRec(app)).decideCalls).toEqual([]);

      const workspace = card.locator('[data-approval-scope="workspace"]');
      const deny = card.locator('.wb-approval-deny-btn');
      const cancel = card.getByRole('button', { name: '取消', exact: true });
      for (const exit of ['取消', 'Escape']) {
        await workspace.press('Enter');
        await expect(workspace).toHaveAttribute('aria-pressed', 'true');
        await deny.press('Enter');
        await expect(cancel).toBeVisible();
        await expect(card.locator('.wb-approval-grant-btn')).toHaveCount(0);
        await deny.press('y');
        await region.press('y');
        await expect(cancel).toBeVisible();
        expect((await readRec(app)).decideCalls).toEqual([]);
        if (exit === '取消') await cancel.press('Enter');
        else await card.locator('[data-wb-approval-row="reason"] input').press('Escape');
        await expect(cancel).toHaveCount(0);
        await expect(deny).toBeFocused();
        await expect(card.locator('[data-approval-scope="once"]')).toHaveAttribute('aria-pressed', 'true');
        await expect(workspace).toHaveAttribute('aria-pressed', 'false');
        expect((await readRec(app)).decideCalls).toEqual([]);
      }

      await card.locator('.wb-approval-grant-btn').press('Enter');
      await expect(card).toHaveCount(0);
      expect(await waitForCalls(app, 'decideCalls', 1)).toEqual([
        { id: session.id, key: approval.key, decision: 'grant' },
      ]);
    } finally {
      await ctx.close();
    }
  });

  test('思考档位：会话级 select 切换 high / off / 默认，逐次经桥写回会话', async () => {
    const session = makeSession({ status: 'succeeded', thoughtLevel: 'medium', approvals: [] });
    const ctx = await launchRound29({ sessions: [session] });
    try {
      const { panel, win, app } = ctx;
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15000 });
      // Wave 44–58：思考档位收进 composer「更多选项」弹层（Portal 挂 body）。
      const select = win.locator('[data-testid="wb-thought-level"]');
      const ensureOptionsOpen = async () => {
        if (!(await select.isVisible().catch(() => false))) {
          await panel.locator('[data-testid="wb-composer-options"]').click();
        }
        await expect(select).toBeVisible({ timeout: 10000 });
      };
      await ensureOptionsOpen();
      await expect(select).toBeEnabled();
      await expect(select).toHaveValue('medium');

      await select.selectOption('high');
      await expect.poll(async () => (await readRec(app)).thoughtCalls.length).toBe(1);
      expect((await readRec(app)).thoughtCalls[0]).toEqual({ id: session.id, thoughtLevel: 'high' });

      await ensureOptionsOpen();
      await expect(select).toHaveValue('high');
      await select.selectOption('off');
      await expect.poll(async () => (await readRec(app)).thoughtCalls.length).toBe(2);
      expect((await readRec(app)).thoughtCalls[1]).toEqual({ id: session.id, thoughtLevel: 'off' });

      await ensureOptionsOpen();
      await expect(select).toHaveValue('off');
      await select.selectOption('');
      await expect.poll(async () => (await readRec(app)).thoughtCalls.length).toBe(3);
      expect((await readRec(app)).thoughtCalls[2]).toEqual({ id: session.id, thoughtLevel: '' });
      await ensureOptionsOpen();
      await expect(select).toHaveValue('');
    } finally {
      await ctx.close();
    }
  });

  test('消息反馈：赞/踩 aria-pressed 与 localStorage 落盘，同档再点取消', async () => {
    const session = makeSession({
      status: 'succeeded',
      approvals: [],
      steps: [
        { seq: 1, kind: 'user', summary: '解释一下这个结果', timestamp: NOW },
        { seq: 2, kind: 'assistant', summary: '这是一条可以反馈的助手消息', timestamp: NOW, stepId: 'qa-fb-step' },
      ],
    });
    const ctx = await launchRound29({ sessions: [session] });
    try {
      const { panel, win } = ctx;
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15000 });
      await expect(panel.locator('[data-testid="wb-msg-feedback"]')).toHaveCount(1, { timeout: 10000 });
      const up = panel.locator('[data-testid="wb-msg-feedback-up"]');
      const down = panel.locator('[data-testid="wb-msg-feedback-down"]');
      await expect(up).toHaveAttribute('aria-pressed', 'false');
      await expect(down).toHaveAttribute('aria-pressed', 'false');

      const readFeedback = () => win.evaluate((key) => JSON.parse(localStorage.getItem(key) || '{}'), FEEDBACK_KEY);
      const feedbackKey = `${session.id}::qa-fb-step`;

      // 消息操作层 hover/focus-within 才显形（pointer-events 随之开启）：
      // 先 hover 消息本体再点，与真人路径一致；直接 click 会在 hit-test
      // 阶段因操作层 pointer-events-none 被判不接收事件。
      await panel.locator('.wb-msg.is-assistant').first().hover();
      await up.click();
      await expect(up).toHaveAttribute('aria-pressed', 'true');
      await expect(down).toHaveAttribute('aria-pressed', 'false');
      await expect.poll(async () => (await readFeedback())[feedbackKey]).toBe('up');
      const notice = panel.locator('[data-testid="wb-msg-feedback-notice"]').first();
      expect(((await notice.textContent()) || '').trim().length).toBeGreaterThan(0);

      await down.click();
      await expect(down).toHaveAttribute('aria-pressed', 'true');
      await expect(up).toHaveAttribute('aria-pressed', 'false');
      await expect.poll(async () => (await readFeedback())[feedbackKey]).toBe('down');

      // 同档再点取消。
      await down.click();
      await expect(down).toHaveAttribute('aria-pressed', 'false');
      await expect.poll(async () => (await readFeedback())[feedbackKey]).toBeUndefined();
    } finally {
      await ctx.close();
    }
  });

  test('Plan 批准卡：接受后切回 guarded 并发送固定执行指令，localStorage 记已批准', async () => {
    const session = makeSession({
      status: 'succeeded',
      permissionMode: 'plan',
      approvals: [],
      steps: [
        { seq: 1, kind: 'user', summary: '帮我制定计划', timestamp: NOW },
        { seq: 2, kind: 'plan', summary: '计划', detail: '1. 读取配置\n2. 修改配置\n3. 验证结果', timestamp: NOW },
      ],
    });
    const ctx = await launchRound29({ sessions: [session], sendStatus: 'running' });
    try {
      const { panel, win, app } = ctx;
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15000 });
      // Wave 57：可解析步骤的 plan 走结构化审批卡（按步勾选 + SHA-256 planDigest）。
      const card = panel.locator('[data-testid="wb-structured-plan-exit"]');
      await expect(card).toBeVisible({ timeout: 15000 });
      await expect(card.locator('[data-testid="wb-plan-exit-step"]').filter({ hasText: '验证结果' })).toBeVisible();

      await card.locator('[data-testid="wb-plan-exit-approve"]').click();
      await expect(card).toHaveCount(0, { timeout: 10000 });

      const scoped = await waitForCalls(app, 'scopedPlanCalls', 1);
      expect(scoped[0]).toMatchObject({
        sessionId: session.id,
        targetMode: 'guarded',
      });
      expect(scoped[0].planDigest).toMatch(/^[0-9a-f]{64}$/);
      expect(scoped[0].approvedStepIds.length).toBe(3);
      const sends = await waitForCalls(app, 'sendCalls', 1);
      expect(sends[0]).toMatchObject({ id: session.id, message: '已批准，请按计划执行' });

      const marks = await win.evaluate((key) => JSON.parse(localStorage.getItem(key) || '{}'), PLAN_APPROVAL_KEY);
      expect(Array.isArray(marks[session.id])).toBe(true);
      expect(marks[session.id].length).toBe(1);
      expect(marks[session.id][0]).toMatch(/^plan-/);
    } finally {
      await ctx.close();
    }
  });
});
