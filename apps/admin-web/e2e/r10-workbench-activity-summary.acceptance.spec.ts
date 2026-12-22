// CI-SKIP: 本 spec 需本机系统 Chrome（playwright channel=chrome）与 5177 Vite dev 服务，CI 不提供该夹具，且依赖本机真 Chromium 渲染 SPA。
// review_by: 2027-01-31 — 复查口径：接进现有 Chromium + Vite dev job 后摘除 CI-SKIP；未复查前不得到期静默保留。
/**
 * 阶段 3 · ③ WorkbenchTimeline 活动折叠摘要 · 真浏览器验收。
 *
 * 验收级别：浏览器（真系统 Chrome + 真 Vite dev 的 SPA 渲染 + 传输层 route 夹具）。
 * 断言折叠头在「未展开」时就能看到 失败 M / 耗时 T，且展开后原有 ToolCard 不变。
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Socket } from 'node:net';

test.use({ channel: 'chrome' });

const BASE_URL = process.env.R10_BASE_URL ?? process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:5177';
const SHOT_DIR = process.env.R10_SHOT_DIR ?? '/tmp/acf-r10-stage3';
const SESSION_ID = 'ses-r10-activity-summary-0001';
const AT = '2026-12-17T10:00:00.000Z';

function detail() {
  return {
    sessionId: SESSION_ID,
    title: '阶段 3 活动折叠摘要验收',
    kind: 'chat',
    status: 'running',
    stepCount: 2,
    steps: [
      { seq: 1, role: 'user', content: '帮我检查主从延迟', createdAt: AT },
      { seq: 2, role: 'assistant', content: '我先看一下。', createdAt: AT },
    ],
    toolCallCount: 3,
    toolCalls: [
      { id: 'tc-1', toolName: 'shell.exec', status: 'success', argsPreview: 'psql -c "SHOW repl_lag"', outputPreview: 'lag 2s', errorSummary: null, createdAt: '2026-12-17T10:00:00.000Z', stateChangedAt: '2026-12-17T10:00:01.000Z' },
      { id: 'tc-2', toolName: 'terminal_send', status: 'failed', argsPreview: 'npm run deploy', outputPreview: '', errorSummary: 'permission denied', createdAt: '2026-12-17T10:00:01.000Z', stateChangedAt: '2026-12-17T10:00:02.400Z' },
      { id: 'tc-3', toolName: 'read_file', status: 'success', argsPreview: 'README.md', outputPreview: 'ok', errorSummary: null, createdAt: '2026-12-17T10:00:02.400Z', stateChangedAt: '2026-12-17T10:00:03.000Z' },
    ],
    approvalItems: [],
    artifacts: [],
  };
}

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
  if (!address || typeof address === 'string') throw new Error('no tcp address for r10 sse server');
  return {
    url: `http://127.0.0.1:${address.port}/r10-stage3-stream`,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function seedApi(page: Page, sseUrl: string) {
  const reply = (route: Route, data: unknown) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 0, data }) });
  await page.route('**/*', async (route) => {
    const req = route.request();
    const rt = req.resourceType();
    const pathname = new URL(req.url()).pathname;
    if (rt === 'eventsource') return route.continue({ url: sseUrl });
    if (rt !== 'fetch' && rt !== 'xhr') return route.continue();
    if (pathname.endsWith(`/workbench/sessions/${SESSION_ID}`)) return reply(route, detail());
    if (pathname.endsWith('/workbench/sessions')) {
      return reply(route, { items: [{ sessionId: SESSION_ID, title: '阶段 3 活动折叠摘要验收', kind: 'chat', status: 'running', createdAt: AT }], total: 1 });
    }
    if (pathname.endsWith('/auth/sse-ticket')) return reply(route, { ticket: 'r10-stage3-ticket', expiresAt: new Date(Date.now() + 30_000).toISOString() });
    if (pathname.endsWith('/metrics/failures')) return reply(route, []);
    if (pathname.endsWith('/projects')) return reply(route, []);
    if (pathname.endsWith('/auth/profile')) return reply(route, { id: 1, username: 'admin', role: 'admin' });
    if (pathname.endsWith('/agent/inbox/counts')) return reply(route, {
      pendingApprovals: 0, waitingSessions: 0, stalled: 0, backlogged: 0, backlogTruncated: false,
      deployments: 0, queueStall: 0, failedSessions: 0, failedWindowHours: 24, degraded: false,
    });
    if (pathname.endsWith('/app-deployments/approvals/pending')) return reply(route, { data: [], total: 0 });
    if (pathname.endsWith('/agent/approvals/pending')) return reply(route, { items: [], total: 0, sessionTotal: 0, returned: 0, truncated: false, degraded: false });
    if (pathname.endsWith('/sop/clarifications/pending') || pathname.endsWith('/sop/assignments/lagging')) {
      return reply(route, { items: [], data: [], total: 0, returned: 0, truncated: false, degraded: false });
    }
    if (pathname.endsWith('/agent/budget')) return reply(route, { maxSteps: 12, maxTokens: 4000, maxToolCalls: 6, wallClockMs: 60_000 });
    return reply(route, { items: [], total: 0 });
  });
}

async function seedAuth(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('autoflow-lang', 'zh');
    localStorage.setItem('autoflow-theme', JSON.stringify({ state: { mode: 'light' }, version: 0 }));
    localStorage.setItem('autoflow-auth', JSON.stringify({
      state: { token: 'r10-stage3-access', refreshToken: 'r10-stage3-refresh', user: { id: 1, username: 'admin', role: 'admin' } },
      version: 0,
    }));
  });
}

async function shot(page: Page, name: string) {
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, `${name}.png`), fullPage: false });
}

for (const vp of [{ name: '1440', width: 1440, height: 900 }, { name: '390', width: 390, height: 844 }]) {
  test.describe(`阶段 3 活动折叠摘要 @${vp.name}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });
    test('折叠头未展开即显示 失败 1 · 耗时 3.0 s，展开仍有原 ToolCard', async ({ page }) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));
      const sse = await startSseServer();
      await seedAuth(page);
      await seedApi(page, sse.url);
      try {
        await page.goto(`${BASE_URL}/workbench?session=${SESSION_ID}`);
        await expect(page.getByTestId('workbench-timeline')).toBeVisible({ timeout: 20_000 });
        const header = page.locator('.cxwb-process-fold .ant-collapse-header').first();
        await expect(header).toBeVisible();
        await expect(header).toHaveAttribute('aria-expanded', 'false');
        const summary = page.getByTestId('workbench-timeline-activity-summary');
        await expect(summary).toHaveText('失败 1 · 耗时 3.0 s');
        await expect(header).toContainText('工具调用（3）');
        await expect(page.getByTestId('workbench-tool-card')).toHaveCount(0);
        await shot(page, `stage3-${vp.name}-collapsed`);
        await header.click();
        await expect(header).toHaveAttribute('aria-expanded', 'true');
        await expect(page.getByTestId('workbench-tool-card')).toHaveCount(3);
        await shot(page, `stage3-${vp.name}-expanded`);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
        expect(pageErrors).toEqual([]);
      } finally {
        await sse.close();
      }
    });
  });
}
