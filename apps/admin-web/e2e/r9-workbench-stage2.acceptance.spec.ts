// CI-SKIP: 本 spec 需本机系统 Chrome（playwright channel=chrome）与 5177 Vite dev 服务，CI 不提供该夹具，且依赖本机真 Chromium 渲染 SPA。
// review_by: 2027-01-31 — 复查口径：接进现有 Chromium + Vite dev job 后摘除 CI-SKIP；未复查前不得到期静默保留。
/**
 * R9 阶段 2 · 中台工作台「决策卡主次 + 上下文用量条」真浏览器验收。
 *
 * 验收级别：浏览器（真系统 Chrome + 真 Vite dev 的 SPA 渲染 + 传输层 route 夹具）。
 * 它不是真后端集成：admin-api / PG / Redis 不在本 spec 内，route 只按 pathname
 * 后缀回契约形状 fixture，全部断言走 DOM / role / data-testid。
 *
 * 覆盖：
 *   1. 待审批卡动作 DOM 顺序 = 拒绝 → 同参免审（本会话） → 批准一次，且「批准一次」是
 *      antd primary 并排最右；已决策卡收敛为 role=status 回执（含 decidedBy）。
 *   2. 上下文用量条：total/window 可得时恰一条 role=progressbar，65 为 warning、
 *      85 为 critical、fill 宽度随百分比；缺 usage 显示「用量未知」且不画假进度。
 *   3. 1440×900 与 390×844 两种视口都验，且无 pageerror、无页面横向溢出。
 *
 * 跑法（先起 `VITE_PORT=5177 npm --prefix apps/admin-web run dev -- --port 5177`）：
 *   cd apps/admin-web && PLAYWRIGHT_BASE_URL=http://127.0.0.1:5177 \
 *     npx playwright test e2e/r9-workbench-stage2.acceptance.spec.ts --config=playwright.config.ts
 * 截图：设 R9_SHOT_DIR 指向临时目录（默认 /tmp/acf-r9-stage2）。
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Socket } from 'node:net';

test.use({ channel: 'chrome' });

const BASE_URL = process.env.R9_BASE_URL ?? process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:5177';
const SHOT_DIR = process.env.R9_SHOT_DIR ?? '/tmp/acf-r9-stage2';
const AT = '2026-12-17T10:00:00.000Z';

type UsageProbe = {
  total?: number;
  window?: number;
  cache?: number;
  input?: number;
  output?: number;
  reasoning?: number;
};

function detailFor(sessionId: string, usage?: UsageProbe) {
  return {
    sessionId,
    title: 'R9 阶段 2 真浏览器验收',
    kind: 'chat',
    status: 'waiting_approval',
    phase: 'waiting_approval',
    waitingFor: '等待人工审批后继续',
    stepCount: 2,
    steps: [
      { seq: 1, role: 'user', content: '帮我检查主从延迟', createdAt: AT },
      { seq: 2, role: 'assistant', content: '我先看一下。', createdAt: AT },
    ],
    toolCallCount: 2,
    toolCalls: [
      { id: 'tc-1', toolName: 'shell.exec', status: 'success', argsPreview: 'psql -c "SHOW repl_lag"', outputPreview: 'lag 2s', errorSummary: null, createdAt: AT, stateChangedAt: AT },
      { id: 'tc-2', toolName: 'terminal_send', status: 'failed', argsPreview: 'npm run deploy', outputPreview: '', errorSummary: 'permission denied', createdAt: AT, stateChangedAt: AT },
    ],
    approvals: { pending: 1, granted: 1 },
    approvalItems: [
      { approvalKey: 'ap-pending-1', toolName: 'terminal_send', status: 'pending', reason: '写操作需要确认', decidedBy: null, createdAt: AT, argsDigest: 'sha256:aaaa', canDecide: true, canWithdraw: false, reviewUrl: null, sessionGrantEligible: true },
      { approvalKey: 'ap-granted-1', toolName: 'shell.exec', status: 'granted', reason: null, decidedBy: 'admin:alice', createdAt: AT, argsDigest: null, canDecide: false, canWithdraw: false, reviewUrl: null },
    ],
    artifacts: [],
    ...(usage ? { usage } : {}),
  };
}

/** 真实 TCP SSE 服务：只保活（不发状态帧），让页面 header 进入「实时」。 */
async function startSseServer() {
  const sockets = new Set<Socket>();
  const server: Server = createServer((req, res) => {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'access-control-allow-origin': '*',
    });
    res.write(': connected\n\n');
    const keepalive = setInterval(() => {
      if (!res.writableEnded) res.write(': keepalive\n\n');
    }, 1000);
    req.on('close', () => clearInterval(keepalive));
    res.on('close', () => clearInterval(keepalive));
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no tcp address for r9 sse server');
  return {
    url: `http://127.0.0.1:${address.port}/r9-stage2-stream`,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function seedApi(page: Page, sseUrl: string, details: Map<string, unknown>) {
  const reply = (route: Route, data: unknown) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 0, data }) });

  await page.route('**/*', async (route) => {
    const req = route.request();
    const rt = req.resourceType();
    const pathname = new URL(req.url()).pathname;
    if (rt === 'eventsource') return route.continue({ url: sseUrl });
    if (rt !== 'fetch' && rt !== 'xhr') return route.continue();
    if (pathname.includes('/workbench/sessions/')) {
      const id = pathname.split('/workbench/sessions/')[1]?.split('/')[0] ?? '';
      const detail = details.get(id);
      if (detail) return reply(route, detail);
    }
    if (pathname.endsWith('/workbench/sessions')) {
      const items = [...details.keys()].map((id) => ({
        sessionId: id,
        title: 'R9 阶段 2 真浏览器验收',
        kind: 'chat',
        status: 'waiting_approval',
        createdAt: AT,
      }));
      return reply(route, { items, total: items.length });
    }
    if (pathname.endsWith('/auth/sse-ticket')) {
      return reply(route, { ticket: 'r9-stage2-ticket', expiresAt: new Date(Date.now() + 30_000).toISOString() });
    }
    if (pathname.endsWith('/metrics/failures')) return reply(route, []);
    if (pathname.endsWith('/projects')) return reply(route, []);
    if (pathname.endsWith('/auth/profile')) return reply(route, { id: 1, username: 'admin', role: 'admin' });
    if (pathname.endsWith('/agent/inbox/counts')) {
      return reply(route, {
        pendingApprovals: 0, waitingSessions: 0, stalled: 0, backlogged: 0,
        backlogTruncated: false, deployments: 0, queueStall: 0,
        failedSessions: 0, failedWindowHours: 24, degraded: false,
      });
    }
    if (pathname.endsWith('/app-deployments/approvals/pending')) return reply(route, { data: [], total: 0 });
    if (pathname.endsWith('/agent/approvals/pending')) {
      return reply(route, { items: [], total: 0, sessionTotal: 0, returned: 0, truncated: false, degraded: false });
    }
    if (pathname.endsWith('/sop/clarifications/pending') || pathname.endsWith('/sop/assignments/lagging')) {
      return reply(route, { items: [], data: [], total: 0, returned: 0, truncated: false, degraded: false });
    }
    if (pathname.endsWith('/agent/budget')) {
      return reply(route, { maxSteps: 12, maxTokens: 4000, maxToolCalls: 6, wallClockMs: 60_000 });
    }
    return reply(route, { items: [], total: 0 });
  });
}

async function seedAuth(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('autoflow-lang', 'zh');
    localStorage.setItem('autoflow-theme', JSON.stringify({ state: { mode: 'light' }, version: 0 }));
    localStorage.setItem('autoflow-auth', JSON.stringify({
      state: {
        token: 'r9-stage2-access',
        refreshToken: 'r9-stage2-refresh',
        user: { id: 1, username: 'admin', role: 'admin' },
      },
      version: 0,
    }));
  });
}

async function shot(page: Page, name: string) {
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, `${name}.png`), fullPage: false });
}

async function openSession(page: Page, id: string, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  await page.goto(`${BASE_URL}/workbench?session=${id}`);
  await expect(page.getByTestId('workbench-timeline')).toBeVisible({ timeout: 20_000 });
}

/** 390 的 inspector 在抽屉里：点「检查面板」入口打开，才能看到用量条。 */
async function ensureInspectorVisible(page: Page, viewportWidth: number) {
  if (viewportWidth >= 1280) return;
  await page.getByRole('button', { name: '检查面板' }).click();
  await expect(page.getByTestId('workbench-context-usage')).toBeVisible();
  await page.waitForTimeout(400);
}

test.describe('R9 阶段 2 真浏览器验收 @1440', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test('审批卡顺序/回执 + 用量条 65% → 1440', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    const sse = await startSseServer();
    const details = new Map<string, unknown>([
      ['ses-r9-1440', detailFor('ses-r9-1440', { total: 65, window: 100, cache: 10, input: 40, output: 10, reasoning: 5 })],
    ]);
    await seedAuth(page);
    await seedApi(page, sse.url, details);
    try {
      await openSession(page, 'ses-r9-1440', { width: 1440, height: 900 });
      const pending = page.locator('[data-testid="workbench-approval-card"][data-approval-key="ap-pending-1"]');
      await expect(pending).toBeVisible();
      const buttons = pending.locator('.cxwb-approval-actions button');
      await expect(buttons).toHaveCount(3);
      const ids = await buttons.evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
      expect(ids).toEqual([
        'workbench-approval-decision-deny',
        'workbench-approval-decision-grant-session',
        'workbench-approval-decision-grant-once',
      ]);
      for (let i = 0; i < 3; i += 1) await expect(buttons.nth(i)).toBeVisible();
      const texts = (await buttons.allTextContents()).map((s) => s.replace(/\s+/g, ''));
      expect(texts[0]).toContain('拒绝');
      expect(texts[1]).toContain('同参免审（本会话）');
      expect(texts[2]).toContain('批准一次');
      await expect(buttons.nth(2)).toHaveClass(/ant-btn-primary/);
      await expect(buttons.nth(0)).not.toHaveClass(/ant-btn-primary/);
      const granted = page.locator('[data-testid="workbench-approval-card"][data-approval-key="ap-granted-1"]');
      await expect(granted.getByRole('status')).toBeVisible();
      await expect(granted.getByRole('status')).toContainText('admin:alice');
      await expect(granted.locator('button')).toHaveCount(0);
      const bar = page.getByTestId('workbench-context-usage-bar');
      await expect(bar).toHaveCount(1);
      await expect(bar).toHaveAttribute('aria-valuenow', '65');
      await expect(bar).toHaveClass(/is-warning/);
      await expect(page.locator('.cxwb-context-usage-fill')).toHaveAttribute('style', /width: 65%/);
      const overflow = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
      }));
      expect(overflow.sw).toBeLessThanOrEqual(overflow.cw + 1);
      expect(pageErrors).toEqual([]);
      await shot(page, 'r9-1440-approval-usage-65');
    } finally {
      await sse.close();
    }
  });
});

test.describe('R9 阶段 2 真浏览器验收 @390', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test('审批卡顺序/回执 + 用量条缺字段 — → 390', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    const sse = await startSseServer();
    const details = new Map<string, unknown>([['ses-r9-390', detailFor('ses-r9-390')]]);
    await seedAuth(page);
    await seedApi(page, sse.url, details);
    try {
      await openSession(page, 'ses-r9-390', { width: 390, height: 844 });
      const pending = page.locator('[data-testid="workbench-approval-card"][data-approval-key="ap-pending-1"]');
      await expect(pending).toBeVisible();
      const buttons = pending.locator('.cxwb-approval-actions button');
      await expect(buttons).toHaveCount(3);
      for (let i = 0; i < 3; i += 1) await expect(buttons.nth(i)).toBeVisible();
      const ids = await buttons.evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
      expect(ids).toEqual([
        'workbench-approval-decision-deny',
        'workbench-approval-decision-grant-session',
        'workbench-approval-decision-grant-once',
      ]);
      await expect(page.locator('[data-testid="workbench-approval-card"][data-approval-key="ap-granted-1"]').getByRole('status')).toBeVisible();
      await shot(page, 'r9-390-approval-and-receipt');
      await ensureInspectorVisible(page, 390);
      await expect(page.getByTestId('workbench-context-usage-missing')).toHaveText('用量未知');
      await expect(page.getByTestId('workbench-context-usage-missing')).toHaveAttribute(
        'title',
        '会话详情未提供用量数据',
      );
      await expect(page.locator('[role="progressbar"]')).toHaveCount(0);
      const overflow = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
      }));
      expect(overflow.sw).toBeLessThanOrEqual(overflow.cw + 1);
      expect(pageErrors).toEqual([]);
      await shot(page, 'r9-390-usage-missing-after-open');
    } finally {
      await sse.close();
    }
  });
});

test.describe('R9 阶段 2 · 用量条 85/65 分级 @1440', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test('85 为 critical，65 为 warning（单条 progressbar）', async ({ page }) => {
    const sse = await startSseServer();
    const details = new Map<string, unknown>([
      ['ses-r9-85', detailFor('ses-r9-85', { total: 85, window: 100, cache: 0, input: 80, output: 5, reasoning: 0 })],
    ]);
    await seedAuth(page);
    await seedApi(page, sse.url, details);
    try {
      await openSession(page, 'ses-r9-85', { width: 1440, height: 900 });
      const bar = page.getByTestId('workbench-context-usage-bar');
      await expect(bar).toHaveCount(1);
      await expect(bar).toHaveAttribute('aria-valuenow', '85');
      await expect(bar).toHaveClass(/is-critical/);
      await expect(page.locator('.cxwb-context-usage-fill')).toHaveAttribute('style', /width: 85%/);
      await expect(page.locator('[role="progressbar"]')).toHaveCount(1);
      await shot(page, 'r9-1440-usage-85-critical');
    } finally {
      await sse.close();
    }
  });
});
