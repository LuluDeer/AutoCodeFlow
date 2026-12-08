import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { QueueStallSnapshot } from '../src/api/inbox';

// 浏览器验收证据：每条用例结束后附一张真实页面截图（含通过用例），并把 PNG 直接落到验收证据目录。
test.afterEach(async ({ page }, testInfo) => {
  const name = testInfo.title.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 90);
  const png = await page.screenshot();
  const dir = process.env.INBOX_SHOT_DIR;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true });
  }
  await testInfo.attach(`screenshot-${name}`, { body: png, contentType: 'image/png' });
});

// 走真实收件箱路由和 HTTP 客户端。仅替身登录态与 API，收件箱恢复动作应当只读。
const user = { id: 243, username: 'inbox-browser-reviewer', role: 'admin' };
const pendingTitle = '浏览器验收待审部署';
const allClearTitle = '当前没有待你处理的事项';
const failedSession = { id: 'inbox-browser-failure', title: '小时汇总失败', errorMessage: '数据源读取超时' };
const healthyQueue: QueueStallSnapshot = {
  stalled: false, reason: null, pendingJobs: 0, degraded: false, degradedCounts: false, workersKnown: true,
};
type Scenario = 'pending' | 'clear' | 'unknownCount' | 'failedRead' | 'newFailure';

async function openInbox(page: Page, scenario: Scenario, options: {
  section?: 'agentFailures' | 'queueStall'; queueStall?: QueueStallSnapshot;
} = {}) {
  const { section = 'agentFailures', queueStall = healthyQueue } = options;
  const deployments = scenario === 'pending' ? [{
    id: 'deployment-for-review', applicationId: 'app-for-review',
    application: { name: pendingTitle }, approvalStatus: 'pending_approval',
    approvalMeta: { requestedBy: 2, requestedByName: 'reviewer', requestedAt: '2026-01-01T09:00:00Z' },
  }] : [];
  const emptyCollection = { items: [], total: 0, returned: 0, truncated: false, degraded: false };
  const responses: Record<string, unknown> = {
    '/auth/oidc/status': { enabled: false },
    '/auth/profile': user,
    '/projects': [],
    '/agent/inbox/counts': {
      deployments: deployments.length, pendingApprovals: 0, waitingSessions: 0,
      failedSessions: scenario === 'unknownCount' ? null : 0, failedWindowHours: 24,
      degraded: scenario === 'unknownCount' || queueStall.degraded,
      queueStall: queueStall.degraded ? null : Number(queueStall.stalled),
      stalled: 0, backlogged: 0, backlogTruncated: false,
    },
    '/app-deployments/approvals/pending': { data: deployments, total: deployments.length },
    '/agent/approvals/pending': { ...emptyCollection, sessionTotal: 0, stalled: [], stalledTotal: 0 },
    '/agent/sessions': { items: [], total: 0 },
    '/agent/sessions/backlogged': { sessionIds: [], count: 0, probed: 0, truncated: false },
    // 健康队列同样返回观测快照，不能把这张信息卡当作一条待办。
    '/agent/sessions/queue-stall': queueStall,
    '/agent/sessions/queue-idle': { idleStuck: false, oldestAgeMs: 0, thresholdMs: 900000, waitingCount: 0, retried: false, suppressedBy: null, degraded: false },
    '/sop/clarifications/pending': emptyCollection,
    '/sop/assignments/lagging': emptyCollection,
    '/metrics/failures': [],
  };

  await page.addInitScript((profile) => {
    localStorage.setItem('autoflow-lang', 'zh');
    localStorage.setItem('autoflow-auth', JSON.stringify({
      state: { token: 'inbox-browser-fixture', refreshToken: 'inbox-browser-fixture', user: profile }, version: 0,
    }));
  }, user);
  const reads: URL[] = [];
  const writes: string[] = [];
  await page.route(/^https?:\/\/[^/]+\/api\//, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.slice('/api'.length);
    if (request.method() !== 'GET') {
      writes.push(`${request.method()} ${path}`);
      return route.fulfill({ status: 405, json: {} });
    }
    reads.push(url);
    if (path === '/agent/sessions' && url.searchParams.get('status') === 'failed') {
      if (scenario === 'failedRead') {
        return route.fulfill({ status: 503, json: { message: '失败会话暂不可读' } });
      }
      if (scenario === 'newFailure') {
        // 独立计数刚报零，这次列表读取已能返回窗口内的新失败会话。
        const now = new Date().toISOString();
        return route.fulfill({ json: { items: [{
          ...failedSession, status: 'failed', kind: 'chat', createdAt: now, finishedAt: now,
        }], total: 1 } });
      }
    }
    if (path in responses) return route.fulfill({ json: responses[path] });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(`/inbox?sections=${section}&probe=keep`);
  await expect(page.getByTestId('inbox-page')).toBeVisible({ timeout: 15_000 });
  return { reads, writes };
}

test('零条失败会话的深链给出筛选空态，恢复后可见实际待办并保留其他参数', async ({ page }) => {
  const { writes } = await openInbox(page, 'pending');
  const inbox = page.getByTestId('inbox-page');
  const filtered = inbox.getByTestId('inbox-filtered-empty');
  await expect(filtered.getByText('当前筛选下没有可显示的小节', { exact: true })).toBeVisible();
  await expect(page).toHaveURL((url) => url.searchParams.get('sections') === 'agentFailures');
  await expect(inbox.getByText(allClearTitle)).toHaveCount(0);
  await expect(inbox.getByText(pendingTitle)).toHaveCount(0);
  await expect(inbox.getByTestId(/^inbox-group-/)).toHaveCount(0);
  await expect(inbox.getByText(/Agent 会话失败|待人工答复的 SOP 澄清|阻塞工单/)).toHaveCount(0);

  await filtered.getByRole('button', { name: '查看完整收件箱' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/inbox'
    && !url.searchParams.has('sections') && url.searchParams.get('probe') === 'keep');
  const row = inbox.getByTestId('inbox-row-deployments');
  await expect(row.getByText(pendingTitle, { exact: true })).toBeVisible();
  await expect(row.getByRole('link')).toHaveAttribute('href', '/applications/app-for-review');
  await expect(filtered).toHaveCount(0);
  await expect(inbox.getByTestId(/^inbox-section-(agentFailures|sopClarifications|sopBlocked)$/)).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('已知全零且队列健康时，深链展示全清', async ({ page }) => {
  const { writes } = await openInbox(page, 'clear');
  const inbox = page.getByTestId('inbox-page');
  await expect(inbox.getByText(allClearTitle, { exact: true })).toBeVisible();
  await expect(inbox.getByTestId('inbox-filtered-empty')).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('失败会话计数未知时保留小节并提示计数不可用', async ({ page }) => {
  const { writes } = await openInbox(page, 'unknownCount');
  const inbox = page.getByTestId('inbox-page');
  const section = inbox.getByTestId('inbox-section-agentFailures');
  await expect(section.getByTestId('inbox-count-agentFailures')).toContainText('—');
  await expect(section.getByTestId('inbox-degraded-agentFailures')).toBeVisible();
  await expect(inbox.getByText(allClearTitle)).toHaveCount(0);
  await expect(inbox.getByTestId('inbox-filtered-empty')).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('选中的失败会话读取错误时显示可重试的节，保留深链', async ({ page }) => {
  const { writes } = await openInbox(page, 'failedRead');
  const inbox = page.getByTestId('inbox-page');
  const error = inbox.getByTestId('inbox-section-agentFailures').getByRole('alert');
  await expect(error.getByRole('button', { name: /重试/ })).toBeVisible({ timeout: 15_000 });
  await expect(inbox.getByText(allClearTitle)).toHaveCount(0);
  await expect(inbox.getByTestId('inbox-filtered-empty')).toHaveCount(0);
  await expect(page).toHaveURL((url) => url.searchParams.get('sections') === 'agentFailures');
  expect(writes).toEqual([]);
});

for (const stalled of [false, true]) {
  test(`队列深链结构降级且 stalled=${stalled} 时显示判定不完整，保留读数并省去确诊和处置`, async ({ page }) => {
    const queueStall = stalled
      ? { stalled, reason: 'paused', pendingJobs: 3, degraded: true, degradedCounts: true, workersKnown: false }
      : { ...healthyQueue, degraded: true };
    const { reads, writes } = await openInbox(page, 'clear', { section: 'queueStall', queueStall });
    const inbox = page.getByTestId('inbox-page');
    const alert = inbox.getByTestId('inbox-section-queueStall').getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).not.toContainText(/队列运行正常|队列可能已停摆|暂停|没有 worker|admin-api|检查|恢复/);
    await expect(alert.getByText('判定不完整', { exact: true })).toBeVisible();
    await expect(alert).toContainText(stalled ? '等待任务 3+ 个' : '等待任务 0 个');
    if (stalled) await expect(alert).toContainText('可能不止这些');
    await expect(alert.getByRole('button')).toHaveCount(0);
    await expect(alert.getByRole('link')).toHaveCount(1);
    await expect(alert.getByRole('link', { name: '查看会话' })).toHaveAttribute('href', '/agent-sessions');
    await expect(inbox.getByText(allClearTitle)).toHaveCount(0);
    await expect(inbox.getByTestId('inbox-filtered-empty')).toHaveCount(0);
    await expect(page).toHaveURL((url) => url.searchParams.get('sections') === 'queueStall'
      && url.searchParams.get('probe') === 'keep');
    expect(reads.some((url) => url.pathname === '/api/agent/sessions/queue-stall')).toBe(true);
    expect(writes).toEqual([]);
  });
}

test('仅计数降级时仍显示可靠停摆以及排队数下界', async ({ page }) => {
  const { writes } = await openInbox(page, 'clear', { section: 'queueStall', queueStall: {
    ...healthyQueue, stalled: true, reason: 'paused', pendingJobs: 3, degradedCounts: true,
  } });
  const alert = page.getByTestId('inbox-section-queueStall').getByRole('alert');
  await expect(alert.getByText('队列可能已停摆', { exact: true })).toBeVisible();
  await expect(alert).toContainText('等待任务 3+ 个');
  await expect(alert).toContainText('可能不止这些');
  await expect(alert).toContainText('恢复后队列才会继续消费');
  await expect(alert).not.toContainText('判定不完整');
  expect(writes).toEqual([]);
});

test('失败会话计数先报零，列表新返回的事项有失败原因与详情链接', async ({ page }) => {
  const { reads, writes } = await openInbox(page, 'newFailure');
  const inbox = page.getByTestId('inbox-page');
  const section = inbox.getByTestId('inbox-section-agentFailures');
  const row = section.getByTestId('inbox-row-agentFailures');
  await expect(row.getByText(failedSession.title, { exact: true })).toBeVisible();
  await expect(row.getByText(failedSession.errorMessage, { exact: true })).toBeVisible();
  const link = row.getByRole('link', { name: '查看详情' });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', `/agent-sessions?session=${failedSession.id}&status=failed`);
  await expect(section.getByTestId('inbox-count-agentFailures')).not.toContainText('共 0 条');
  await expect(inbox.getByText(allClearTitle)).toHaveCount(0);
  await expect(inbox.getByTestId('inbox-filtered-empty')).toHaveCount(0);
  await expect(page).toHaveURL((url) => url.searchParams.get('sections') === 'agentFailures'
    && url.searchParams.get('probe') === 'keep');
  const countIndex = reads.findIndex((url) => url.pathname === '/api/agent/inbox/counts');
  const listIndex = reads.findIndex((url) => url.pathname === '/api/agent/sessions'
    && url.searchParams.get('status') === 'failed' && url.searchParams.has('since'));
  expect(countIndex).toBeGreaterThanOrEqual(0);
  expect(listIndex).toBeGreaterThan(countIndex);
  expect(writes).toEqual([]);
});
