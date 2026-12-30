'use strict';

require('./electron-win-cleanup').installWinCleanupHooks();
const { test, expect } = require('@playwright/test');
const { launchRound29, makeSession, NOW } = require('./round29-fixtures');

const seenKey = 'acf.needs-you.seen.v1';
const title = 'Review all proposed changes from the external integrations and infrastructure team';
const toolName = 'a-very-long-tool-name-without-spaces-from-an-external-integration';

test('the Needs you disclosure leaves the session tree visible and restores focus at 800×560', async () => {
  test.setTimeout(120_000);
  const idle = makeSession({ id: 'queue-idle', title: 'Unrelated session' });
  const sessions = Array.from({ length: 9 }, (_, i) => makeSession({
    id: `queue-waiting-${i}`,
    title: `${title} ${i}`,
    status: 'waiting_approval',
    approvals: [{
      key: `queue-approval-${i}`, tool: toolName,
      status: 'pending', createdAt: NOW, detail: 'A very long confirmation preview that must wrap inside the rail. '.repeat(4),
    }],
  }));
  const { app, win, panel, close } = await launchRound29({
    sessions: [idle, ...sessions],
    config: { uiLanguage: 'en', agentPermissionProfile: 'standard', agentCodeExecution: 'sandbox' },
  });
  try {
    const rail = panel.getByTestId('wb-rail');
    const toggle = rail.getByTestId('needs-you-toggle');
    const content = rail.getByTestId('needs-you-content');
    const newSession = rail.getByTestId('wb-new-session');
    const workspaceHeading = rail.getByRole('heading', { name: /^workspaces$/i });
    const workspace = rail.getByTestId('wb-project-group').first();
    const summary = toggle.getByTestId('needs-you-summary');
    const unread = rail.getByTestId('needs-you-unread');
    const markAll = rail.getByTestId('needs-you-mark-all-read');
    const seen = () => win.evaluate((key) => localStorage.getItem(key), seenKey);

    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAccessibleName(/^Needs you, 9 unread, 9 pending/);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(summary).toHaveCount(1);
    await expect(summary).toHaveText('9 pending');
    await expect(unread).toHaveCount(0);
    await expect(markAll).toHaveCount(0);
    await expect(newSession).toBeVisible();
    await expect(workspaceHeading).toBeVisible();
    await expect(workspace).toBeVisible();
    const collapsed = await workspace.boundingBox();
    const triggerBounds = await toggle.boundingBox();
    const headerBounds = await newSession.boundingBox();
    const headingBounds = await workspaceHeading.boundingBox();
    expect(triggerBounds.y).toBeGreaterThanOrEqual(headerBounds.y + headerBounds.height);
    expect(headingBounds.y - (triggerBounds.y + triggerBounds.height)).toBeGreaterThanOrEqual(6);
    expect(collapsed.y).toBeGreaterThan(headingBounds.y + headingBounds.height);
    expect(Math.abs(collapsed.x - triggerBounds.x)).toBeLessThanOrEqual(1);
    expect(triggerBounds.height).toBeGreaterThanOrEqual(24);
    expect(triggerBounds.height).toBeLessThanOrEqual(32);

    const initialSeen = await seen();
    await toggle.focus();
    await win.keyboard.press('Enter');
    await expect(content).toBeVisible();
    await expect(unread).toHaveText('9 unread');
    await expect(toggle).toBeFocused();
    await expect(workspace).toBeVisible();
    expect((await workspace.boundingBox()).y - collapsed.y).toBeGreaterThanOrEqual(48);
    await markAll.focus();
    await win.keyboard.press('Escape');
    await expect(content).toBeHidden();
    await expect(toggle).toBeFocused();
    expect(await seen()).toBe(initialSeen);

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(800, 560));
    const sidebar = panel.getByTestId('wb-sidebar-toggle');
    await expect(sidebar).toHaveAttribute('aria-expanded', 'false');
    await sidebar.click();
    await expect(rail).toHaveRole('dialog');
    await toggle.focus();
    await win.keyboard.press('Space');
    await expect(content).toBeVisible();
    const list = rail.getByTestId('needs-you-list');
    await expect(list).toBeVisible();
    const metrics = await content.evaluate((node) => ({
      height: node.getBoundingClientRect().height, viewport: window.innerHeight,
      scrollHeight: node.scrollHeight, clientHeight: node.clientHeight,
      scrollWidth: node.scrollWidth, clientWidth: node.clientWidth,
    }));
    expect(metrics.height).toBeLessThanOrEqual(metrics.viewport * 0.24 + 1);
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
    await expect(workspace).toBeInViewport();

    const details = list.locator('[data-testid^="needs-you-detail-toggle-"]').first();
    await expect(list.getByText(toolName, { exact: true })).toHaveCount(0);
    await details.click();
    await expect(list.getByText(toolName, { exact: true })).toHaveAttribute('title', toolName);
    const buttons = await content.locator('button:visible').evaluateAll((nodes) => nodes.map((node) => {
      const { width, height } = node.getBoundingClientRect();
      return { width, height };
    }));
    expect(buttons.length).toBeGreaterThan(3);
    expect(buttons.every(({ width, height }) => width >= 24 && height >= 24)).toBe(true);
    await details.focus();
    await win.keyboard.press('Escape');
    await expect(content).toBeHidden();
    await expect(toggle).toBeFocused();
    await expect(sidebar).toHaveAttribute('aria-expanded', 'true');
    expect(await seen()).toBe(initialSeen);

    await win.keyboard.press('Enter');
    await expect(details).toHaveAttribute('aria-expanded', 'true');
    await markAll.click();
    await expect(unread).toHaveText('0 unread');
    await expect(summary).toHaveText('9 pending');
    await expect(toggle).toHaveAccessibleName(/^Needs you, 0 unread, 9 pending/);
    expect(JSON.parse(await seen()).sort()).toEqual(sessions.map(({ id, approvals }) => `${id}::${approvals[0].key}`).sort());
  } finally {
    await close();
  }
});
