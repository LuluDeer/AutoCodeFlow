/**
 * UX 第 4 级验收：收件箱卡点审批三态标签 + 会话事件深链 + 截断 N+ + 降级通知。
 *
 * 与 diaginbox-inbox.test.tsx（组件级/内存替身）互补：本例用真前端产物 + route-mock
 * loadInbox 的全部端点，走 /inbox 整页路径，验证用户在浏览器里能看到卡点行三态、
 * 点「查看会话事件」深链、积压下界显示 N+、以及计数读不到时的降级提示。
 *
 * 选择器来源（CodeGraph 核实，逐字）：
 *  - InboxPage.tsx:416  inbox-stall-reason-${reason}（三态原因标签）
 *  - InboxPage.tsx:275-279  stalled 行给「查看会话事件」深链（diaginbox.action.viewEvents）
 *  - inbox.ts:440  stuckApprovalItem detailUrl=agentSessionUrl(sessionId)（/agent-sessions?session=）
 *  - InboxPage.tsx:564  inbox-backlog-bounded（N+ 下界计数）
 *  - InboxPage.tsx:584 / api/inbox.ts:1642  inbox-truncated-<key> / inbox-degraded-<key>
 *  - diaginbox.zh.ts:4-8  三态 + 深链文案
 */
import { test, expect, type Page } from '@playwright/test';

const USER = { id: 1, username: 'admin', email: 'admin@autoflow.local', role: 'admin' };
const ISO = (offset = 0) => new Date(Date.now() + offset).toISOString();

function json(body: unknown, status = 200) {
  return { status, contentType: 'application/json', body: JSON.stringify(body) };
}

const stalledRow = (key: string, reason: string) => ({
  approvalKey: key,
  sessionId: `sess-${key}`,
  sessionTitle: `卡点会话-${reason}`,
  toolName: 'shell',
  reason: '审批已通过',
  decidedAt: ISO(-3600000),
  consumeFailure: reason,
});

async function stubApi(page: Page) {
  await page.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    if (req.method() !== 'GET') return route.fulfill(json({ ok: true }, 201));
    if (path === '/auth/oidc/status') return route.fulfill(json({ enabled: false }));
    if (path === '/auth/profile') return route.fulfill(json(USER));
    if (path === '/agent/inbox/counts') {
      return route.fulfill(json({
        deployments: 0, pendingApprovals: 3, waitingSessions: 0,
        failedSessions: 0, stalled: 0, backlogged: 3, queueStall: 0,
        backlogTruncated: true, degraded: false, failedWindowHours: 24,
      }));
    }
    if (path === '/agent/approvals/pending') {
      return route.fulfill(json({
        items: [], total: 0, sessionTotal: 0, returned: 0, truncated: false, degraded: false,
        stalled: [
          stalledRow('a', 'policy_changed'),
          stalledRow('b', 'not_granted'),
          stalledRow('c', 'missing'),
        ],
        stalledTotal: 3,
      }));
    }
    if (path === '/agent/sessions/backlogged') {
      return route.fulfill(json({ sessionIds: ['s1', 's2', 's3'], count: 3, probed: 3, truncated: true }));
    }
    if (path === '/agent/sessions/queue-stall') {
      return route.fulfill(json({ stalled: false, reason: null, pendingJobs: 0, degraded: false, degradedCounts: false, workersKnown: true }));
    }
    if (path === '/agent/sessions/queue-idle') {
      return route.fulfill(json({ idleStuck: false, oldestAgeMs: 0, thresholdMs: 900000, waitingCount: 0, retried: false, suppressedBy: null, degraded: false }));
    }
    if (path === '/agent/sessions') return route.fulfill(json({ items: [], total: 0 }));
    if (path === '/sop/clarifications/pending') return route.fulfill(json({ items: [], total: null, returned: 0, truncated: false, degraded: true }));
    if (path === '/sop/assignments/lagging') return route.fulfill(json({ items: [], total: 0, returned: 0, truncated: false, degraded: false }));
    if (path === '/app-deployments/approvals/pending') return route.fulfill(json({ data: [], total: null }));
    if (path === '/metrics/failures') return route.fulfill(json([]));
    if (path.startsWith('/metrics/')) return route.fulfill(json([]));
    return route.fulfill(json([], 404));
  });
}

async function authenticated(page: Page) {
  await page.addInitScript(([auth]) => {
    localStorage.setItem('autoflow-auth', auth);
    localStorage.setItem('autoflow-lang', 'zh');
  }, [JSON.stringify({ state: { token: 'ux-stub-access', refreshToken: 'ux-stub-refresh', user: USER }, version: 0 })]);
}

test.describe('收件箱卡点诊断浏览器验收（route-mock）', () => {
  test('卡点行三态标签 + 会话事件深链 + N+ 下界 + 降级提示', async ({ page }) => {
    await stubApi(page);
    await authenticated(page);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/inbox');
    const approvals = page.getByTestId('inbox-section-agentApprovals');
    await expect(approvals).toBeVisible({ timeout: 15_000 });

    // 三态原因标签各一枚
    await expect(approvals.getByTestId('inbox-stall-reason-policy_changed')).toBeVisible();
    await expect(approvals.getByTestId('inbox-stall-reason-not_granted')).toBeVisible();
    await expect(approvals.getByTestId('inbox-stall-reason-missing')).toBeVisible();

    // 卡点行不再给「拒绝」，改给「查看会话事件」深链，href 带 session id
    const stalledRow = approvals.locator('[data-testid="inbox-row-agentApprovals"]').filter({ hasText: '卡点会话-policy_changed' });
    const deepLink = stalledRow.getByRole('link', { name: '查看会话事件' });
    await expect(deepLink).toBeVisible();
    expect(await deepLink.getAttribute('href')).toContain('session=sess-a');

    // 积压下界：truncated=true ⇒ 3+（不是 3）
    await expect(page.getByTestId('inbox-backlog-bounded')).toHaveText('3+', { timeout: 10_000 });

    // SOP 澄清 total=null + degraded=true ⇒ 降级提示可见，绝不显示 0
    await expect(page.getByTestId('inbox-degraded-sopClarifications')).toBeVisible();
    expect(errors).toEqual([]);
  });
});
