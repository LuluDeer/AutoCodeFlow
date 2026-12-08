import { expect, test, type Page } from '@playwright/test';

// 走真实收件箱路由和 HTTP 客户端。仅替身登录态与 API，收件箱恢复动作应当只读。
const user = { id: 1, username: 'admin', role: 'admin' };
const deepLink = '/inbox?sections=agentFailures&probe=keep';
const pendingTitle = '浏览器验收待审部署';
const allClearTitle = '当前没有待你处理的事项';
type Scenario = 'pending' | 'clear' | 'unknownCount' | 'failedRead';

async function openInbox(page: Page, scenario: Scenario) {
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
      failedSessions: scenario === 'unknownCount' ? null : 0, degraded: scenario === 'unknownCount',
      stalled: 0, backlogged: 0, queueStall: 0, failedWindowHours: 24, backlogTruncated: false,
    },
    '/app-deployments/approvals/pending': { data: deployments, total: deployments.length },
    '/agent/approvals/pending': { ...emptyCollection, sessionTotal: 0, stalled: [], stalledTotal: 0 },
    '/agent/sessions': { items: [], total: 0 },
    '/agent/sessions/backlogged': { sessionIds: [], count: 0, probed: 0, truncated: false },
    // 健康队列同样返回观测快照，不能把这张信息卡当作一条待办。
    '/agent/sessions/queue-stall': { stalled: false, reason: null, pendingJobs: 0, degraded: false, degradedCounts: false, workersKnown: true },
    '/agent/sessions/queue-idle': { idleStuck: false, oldestAgeMs: 0, thresholdMs: 900000, waitingCount: 0, retried: false, suppressedBy: null, degraded: false },
    '/sop/clarifications/pending': emptyCollection,
    '/sop/assignments/lagging': emptyCollection,
    '/metrics/failures': [],
  };

  await page.addInitScript((profile) => {
    localStorage.setItem('autoflow-lang', 'zh');
    localStorage.setItem('autoflow-auth', JSON.stringify({
      state: { token: 'browser-fixture', refreshToken: 'browser-fixture', user: profile }, version: 0,
    }));
  }, user);
  const writes: string[] = [];
  await page.route(/^https?:\/\/[^/]+\/api\//, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.slice('/api'.length);
    if (request.method() !== 'GET') {
      writes.push(`${request.method()} ${path}`);
      return route.fulfill({ status: 405, json: {} });
    }
    if (scenario === 'failedRead' && path === '/agent/sessions' && url.searchParams.get('status') === 'failed') {
      return route.fulfill({ status: 503, json: { message: '失败会话暂不可读' } });
    }
    if (path in responses) return route.fulfill({ json: responses[path] });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(deepLink);
  await expect(page.getByTestId('inbox-page')).toBeVisible({ timeout: 15_000 });
  return writes;
}

test('零条失败会话的深链给出筛选空态，恢复后可见实际待办并保留其他参数', async ({ page }) => {
  const writes = await openInbox(page, 'pending');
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
  const writes = await openInbox(page, 'clear');
  const inbox = page.getByTestId('inbox-page');
  await expect(inbox.getByText(allClearTitle, { exact: true })).toBeVisible();
  await expect(inbox.getByTestId('inbox-filtered-empty')).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('失败会话计数未知时保留小节并提示计数不可用', async ({ page }) => {
  const writes = await openInbox(page, 'unknownCount');
  const inbox = page.getByTestId('inbox-page');
  const section = inbox.getByTestId('inbox-section-agentFailures');
  await expect(section.getByTestId('inbox-count-agentFailures')).toContainText('—');
  await expect(section.getByTestId('inbox-degraded-agentFailures')).toBeVisible();
  await expect(inbox.getByText(allClearTitle)).toHaveCount(0);
  await expect(inbox.getByTestId('inbox-filtered-empty')).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('选中的失败会话读取错误时显示可重试的节，保留深链', async ({ page }) => {
  const writes = await openInbox(page, 'failedRead');
  const inbox = page.getByTestId('inbox-page');
  const error = inbox.getByTestId('inbox-section-agentFailures').getByRole('alert');
  await expect(error.getByRole('button', { name: /重试/ })).toBeVisible({ timeout: 15_000 });
  await expect(inbox.getByText(allClearTitle)).toHaveCount(0);
  await expect(inbox.getByTestId('inbox-filtered-empty')).toHaveCount(0);
  await expect(page).toHaveURL((url) => url.searchParams.get('sections') === 'agentFailures');
  expect(writes).toEqual([]);
});
