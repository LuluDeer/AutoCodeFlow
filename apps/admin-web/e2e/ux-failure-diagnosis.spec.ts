/**
 * UX 第 4 级验收：失败诊断卡在真实浏览器里「可见 + 可复制」。
 *
 * 与 diagfail-diagnosis.test.tsx（组件级/内存替身）互补：本例用真前端产物 +
 * route-mock GET 单执行详情，走 /tasks/:taskId/executions/:execId 整页路径，
 * 验证用户真正能打开页面、看到诊断卡三要素、点复制后拿到含任务/执行/错误码的载荷。
 * 不连真后端（route-mock），不启动全栈。
 *
 * 选择器来源（均经 CodeGraph 核实，逐字）：
 *  - ExecutionDetailPage.tsx:161  failure-diagnosis-card
 *  - ExecutionDetailPage.tsx:198  diagfail-reason-text
 *  - ExecutionDetailPage.tsx:202  diagfail-action-text
 *  - ExecutionDetailPage.tsx:206  diagfail-error-code
 *  - ExecutionDetailPage.tsx:177  diagfail-copy
 *  - ExecutionDetailPage.tsx:184  diagfail-copy-feedback
 *  - failure-reason-label.ts:139-151 buildFailureDiagnosisText 载荷字段
 */
import { test, expect, type Page } from '@playwright/test';

const USER = { id: 1, username: 'admin', email: 'admin@autoflow.local', role: 'admin' };
const TASK_ID = 't-ux-diag';
const EXEC_ID = 'e-ux-diag';
const ERROR_CODE = 'package_fetch_failed';
const ISO = (offset = 0) => new Date(Date.now() + offset).toISOString();

function json(body: unknown, status = 200) {
  return { status, contentType: 'application/json', body: JSON.stringify(body) };
}

async function stubApi(page: Page) {
  await page.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    if (req.method() !== 'GET') return route.fulfill(json({ ok: true }, 201));
    if (path === '/auth/oidc/status') return route.fulfill(json({ enabled: false }));
    if (path === '/auth/profile') return route.fulfill(json(USER));
    if (path === `/tasks/${TASK_ID}/executions/${EXEC_ID}`) {
      return route.fulfill(json({
        id: EXEC_ID,
        taskId: TASK_ID,
        taskName: '诊断走查任务',
        status: 'failed',
        triggerType: 'manual',
        failureReason: ERROR_CODE,
        errorMessage: 'package tarball not reachable',
        startTime: ISO(-60000),
        endTime: ISO(),
        createdAt: ISO(-60000),
        params: {},
        logs: 'fetch failed',
      }));
    }
    if (path === `/tasks/${TASK_ID}`) {
      return route.fulfill(json({
        id: TASK_ID, name: '诊断走查任务', runtime: 'python', entrypoint: 'main.py',
        status: 'active', triggerType: 'manual', params: {}, createdAt: ISO(-60000), updatedAt: ISO(),
      }));
    }
    if (path === `/tasks/${TASK_ID}/executions/${EXEC_ID}/report`) {
      return route.fulfill(json({ execution: { id: EXEC_ID }, timeline: [], report: null }));
    }
    if (path === `/tasks/${TASK_ID}/executions/${EXEC_ID}/logs`) {
      return route.fulfill(json({ lines: ['fetch failed'], lineNumbers: [1], nextCursor: null, logsPurged: false, logsPurgedAt: null }));
    }
    if (path === `/tasks/${TASK_ID}/executions/${EXEC_ID}/artifacts`) {
      return route.fulfill(json([]));
    }
    if (path === `/tasks/executions/${EXEC_ID}/artifacts`) return route.fulfill(json([]));
    if (path.endsWith('/logs/stream')) return route.abort();
    if (path.startsWith('/metrics/')) return route.fulfill(json([]));
    if (path === '/agent/inbox/counts') return route.fulfill(json({ deployments: 0, pendingApprovals: 0, waitingSessions: 0, failedSessions: 0, degraded: false }));
    return route.fulfill(json([], 404));
  });
}

async function authenticated(page: Page) {
  await page.addInitScript(([auth]) => {
    localStorage.setItem('autoflow-auth', auth);
    localStorage.setItem('autoflow-lang', 'zh');
  }, [JSON.stringify({ state: { token: 'ux-stub-access', refreshToken: 'ux-stub-refresh', user: USER }, version: 0 })]);
}

test.describe('失败诊断卡浏览器验收（route-mock）', () => {
  test('failed + failureReason=package_fetch_failed → 诊断卡可见且复制载荷含 task/exec/errorCode', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await stubApi(page);
    await authenticated(page);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto(`/tasks/${TASK_ID}/executions/${EXEC_ID}`);
    const card = page.getByTestId('failure-diagnosis-card');
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(card.getByTestId('diagfail-reason-text')).toBeVisible();
    await expect(card.getByTestId('diagfail-action-text')).toBeVisible();
    await expect(card.getByTestId('diagfail-error-code')).toHaveText(ERROR_CODE);

    await card.getByTestId('diagfail-copy').click();
    await expect(card.getByTestId('diagfail-copy-feedback')).toBeVisible({ timeout: 5_000 });
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain(TASK_ID);
    expect(copied).toContain(EXEC_ID);
    expect(copied).toContain(ERROR_CODE);
    expect(errors).toEqual([]);
  });
});
