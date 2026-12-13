/**
 * 员工工位 v1 · 浏览器旅程验收（route-stub，Level 3：真生产 bundle + 真 Chromium）。
 *
 * ## 旅程（用户可验收路径）
 *   1. 进入 /workbench：员工区可见，列表行渲染姓名 / 岗位 / 能力数徽标；
 *   2. 点击员工行 → 出现对话 chip（草稿态，未发任何建会话请求）；
 *   3. 输入提示词并提交 → 命中 POST /api/employee-desk/:id/sessions（不调通用
 *      chat-sessions）；
 *   4. 收到 201 回执后，草稿 chip 退出，会话时间线接管（GET /workbench/sessions/:id）。
 *
 * ## 验收级别（诚实标注）
 *   - 浏览器级：真实 `vite build` 产物 + `vite preview` 静态服务 + 真实 Chromium，
 *     断言全部走 DOM text / data-testid；React 状态机、路由、真实 DOM 渲染均为生产路径。
 *   - 传输层替身：`page.route` 只拦 fetch / xhr / eventsource；document / script /
 *     stylesheet / image 一律 continue。
 *   - 不证明：真 admin-api、真 PG、真 JWT/SSE 校验、任何落库副作用。Level 4（真后端
 *     全栈）不在本 spec 覆盖范围内。
 *
 * ## 夹具口径
 *   员工 emp-1：E∩G=[report.daily]，能力行已注册；无过期 / 无授权 / 空交集等对照行
 *   不在本 stub 旅程内（那些闸门行为由 admin-api 真 PG e2e 用例 ③/④/⑥b 覆盖）。
 */
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page, type Route } from '@playwright/test';

// 员工深链只接受 UUID（parseEmployeeIdFromHash 的形状校验），stub 主键必须同形；
// 旧值 'emp-desk-1' 会在点行后落到 invalid 提示而不是草稿 chip。
const EMPLOYEE_ID = '11111111-1111-4111-8111-111111111111';
const EMPLOYEE_SESSION_ID = 'emp-sess-1';
const EMPLOYEE_THREAD_ID = 'emp-thread-1';
const EMPLOYEE_NAME = '财务小美';
const EMPLOYEE_TITLE = '财务';

const SHOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'artifacts', 'verification', 'employee-desk-shots');

const deskList = {
  data: [
    {
      employeeId: EMPLOYEE_ID,
      name: EMPLOYEE_NAME,
      title: EMPLOYEE_TITLE,
      avatar: null,
      currentVersion: { id: 'ver-1', version: 3, publishedAt: '2026-12-01T00:00:00.000Z' },
      grant: { id: 'grant-1', expiresAt: null },
      capabilities: [{ key: 'report.daily', label: '日报生成' }],
      threadCount: 2,
      lastActiveAt: '2026-12-10T08:00:00.000Z',
    },
  ],
  total: 1,
  page: 1,
  pageSize: 50,
};

const sessionDetail = {
  sessionId: EMPLOYEE_SESSION_ID,
  title: '本周失败巡检',
  kind: 'employee_chat',
  status: 'pending',
  steps: [
    { seq: 1, role: 'user', content: '帮我看一下本周失败的执行', createdAt: '2026-12-10T08:01:00.000Z' },
  ],
  toolCalls: [],
  approvalItems: [],
  artifacts: [],
};

interface Harness {
  deskCalls: () => number;
  startCalls: () => number;
  startBody: () => { employeeId: string; prompt: string } | null;
  detailCalls: () => number;
  chatSessionCalls: () => number;
}

async function seedApi(page: Page): Promise<Harness> {
  let deskCalls = 0;
  let startCalls = 0;
  let chatSessionCalls = 0;
  let detailCalls = 0;
  let startBody: { employeeId: string; prompt: string } | null = null;

  const reply = (route: Route, data: unknown, status = 200) =>
    route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify({ code: 0, data }),
    });

  await page.route('**/*', async (route) => {
    const req = route.request();
    const rt = req.resourceType();
    const pathname = new URL(req.url()).pathname;

    if (rt === 'eventsource') {
      // SSE：只回注释帧保活，不注入任何状态帧（本旅程不验证流式同步）。
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
        body: ': keepalive\n\n',
      });
    }
    if (rt !== 'fetch' && rt !== 'xhr') return route.continue();

    // 只读兜底端点（顶栏 / 侧栏无副作用）。
    if (pathname.endsWith('/auth/profile')) return reply(route, { id: 42, username: 'alice', role: 'user' });
    if (pathname.endsWith('/auth/sse-ticket')) {
      return reply(route, { ticket: 'desk-stub-ticket', expiresAt: new Date(Date.now() + 30_000).toISOString() });
    }
    if (pathname.endsWith('/projects')) return reply(route, []);
    if (pathname.endsWith('/metrics/failures')) return reply(route, []);
    if (pathname.endsWith('/agent/inbox/counts')) {
      return reply(route, {
        pendingApprovals: 0, waitingSessions: 0, stalled: 0, backlogged: 0, backlogTruncated: false,
        deployments: 0, queueStall: 0, failedSessions: 0, failedWindowHours: 24, degraded: false,
      });
    }

    // 工位列表。
    if (pathname.endsWith('/employee-desk') && req.method() === 'GET') {
      deskCalls += 1;
      return reply(route, deskList);
    }

    // 工位启动会话（POST /employee-desk/:id/sessions）。
    if (pathname.endsWith(`/employee-desk/${EMPLOYEE_ID}/sessions`) && req.method() === 'POST') {
      startCalls += 1;
      const payload = req.postDataJSON() as { prompt?: string } | null;
      startBody = { employeeId: EMPLOYEE_ID, prompt: payload?.prompt?.trim() ?? '' };
      return reply(route, {
        sessionId: EMPLOYEE_SESSION_ID,
        threadId: EMPLOYEE_THREAD_ID,
        status: 'pending',
        kind: 'employee_chat',
        employee: { id: EMPLOYEE_ID, name: EMPLOYEE_NAME, version: 3 },
      }, 201);
    }

    // 通用会话列表 / 详情（员工态提交不应命中通用 chat-sessions）。
    if (pathname.endsWith('/workbench/sessions') && req.method() === 'GET') {
      return reply(route, { items: [], total: 0 });
    }
    if (pathname.match(/\/workbench\/sessions\/[^/]+$/) && req.method() === 'GET') {
      detailCalls += 1;
      return reply(route, sessionDetail);
    }
    if (pathname.endsWith('/workbench/chat-sessions') && req.method() === 'POST') {
      chatSessionCalls += 1;
      return reply(route, { sessionId: 'should-not-happen', status: 'pending', kind: 'chat', initialStepPersisted: true });
    }

    return reply(route, { items: [], total: 0 });
  });

  return {
    deskCalls: () => deskCalls,
    startCalls: () => startCalls,
    startBody: () => startBody,
    detailCalls: () => detailCalls,
    chatSessionCalls: () => chatSessionCalls,
  };
}

async function seedAuth(page: Page) {
  await page.addInitScript((profile) => {
    localStorage.setItem('autoflow-lang', 'zh');
    localStorage.setItem('autoflow-auth', JSON.stringify({
      state: { token: 'desk-stub-access', refreshToken: 'desk-stub-refresh', user: profile },
      version: 0,
    }));
  }, { id: 42, username: 'alice', role: 'user' });
}

async function shot(page: Page, name: string) {
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, `${name}.png`), fullPage: true });
}

test('员工工位旅程：列表可见 → 点行草稿 chip → 提交打工位端点 → 时间线接管', async ({ page }) => {
  test.info().annotations.push({
    type: 'coverage-level',
    description:
      'Level 3 浏览器-stub：真生产 bundle + 真 Chromium，API/落库/真后端均为 route 替身；'
      + 'Level 4 真后端全栈旅程未在本 spec 覆盖。',
  });

  const harness = await seedApi(page);
  await seedAuth(page);
  await page.goto('/workbench');

  // 1. 员工区可见：行内姓名 / 岗位 / 能力徽标。
  const section = page.getByTestId('workbench-employees');
  await expect(section, '非空工位列表必须渲染员工区').toBeVisible({ timeout: 20_000 });
  const row = section.getByTestId('workbench-rail-employee');
  await expect(row).toContainText(EMPLOYEE_NAME);
  await expect(row).toContainText(EMPLOYEE_TITLE);
  await expect(row.getByTestId('workbench-employee-capabilities')).toContainText('1 项能力');
  await expect.poll(() => harness.deskCalls()).toBeGreaterThan(0);
  await shot(page, '01-desk-list');

  // 2. 点行进草稿态：chip 出现；此时还不能发建会话请求。
  await row.click();
  const chip = page.getByTestId('workbench-employee-chip');
  await expect(chip).toBeVisible();
  await expect(chip).toContainText(EMPLOYEE_NAME);
  await expect(chip).toContainText(EMPLOYEE_TITLE);
  expect(harness.startCalls()).toBe(0);
  expect(harness.chatSessionCalls()).toBe(0);
  await shot(page, '02-employee-chip');

  // 3. 输入提示词并提交。
  const input = page.getByTestId('workbench-composer-input');
  await input.fill('帮我看一下本周失败的执行');
  await page.getByTestId('workbench-send').click();

  // 4. 提交命中工位端点（payload 带 prompt），不调通用 chat-sessions。
  await expect.poll(() => harness.startCalls(), '提交必须命中 POST /employee-desk/:id/sessions').toBe(1);
  expect(harness.startBody()).toEqual({ employeeId: EMPLOYEE_ID, prompt: '帮我看一下本周失败的执行' });
  expect(harness.chatSessionCalls(), '员工态提交不得走通用 chat-sessions').toBe(0);

  // 5. 回执后草稿 chip 退出，会话时间线接管；详情按回执 sessionId 拉取。
  await expect(page.getByTestId('workbench-employee-chip')).toHaveCount(0);
  await expect(page.getByTestId('workbench-center-timeline')).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => harness.detailCalls()).toBeGreaterThan(0);
  await shot(page, '03-timeline-after-start');
});
