/**
 * 第 244 轮独立浏览器验收 · 工作台 terminal `synced` 终态同步竞态
 *
 * ## GCO 证伪判据
 *   「terminal `synced` 帧（status=succeeded）先到，而会话详情 REST 延迟/失败时，
 *     工作台时间线必须立即显示终态（已完成），不能永久停在『运行中』；
 *     随后迟到的 REST 即便仍返回 running，也不能把终态打回运行中。」
 *
 * ## 验收级别（诚实标注）
 *   - **浏览器级**：真实生产 Vite `vite build` 产物 + `vite preview` 静态服务 +
 *     真实 Chromium（Playwright）渲染真实 SPA；所有断言走 DOM text / data-testid。
 *   - **传输层替身**：`page.route` 只拦 fetch / xhr / eventsource 三类 API 请求，
 *     按 pathname **后缀**分派；document / script / stylesheet / image 一律 continue。
 *     绝不覆盖 `VITE_API_URL_*`（一旦改 baseURL，后缀匹配会假绿）。
 *   - **API 替身边界（明确）**：
 *     * 替身：会话详情 `GET /api/workbench/sessions/:id`（bootstrap 返 running，
 *       `synced` 之后按用例分别挂起 / 503 / 延迟返回 running）、`POST /api/auth/sse-ticket`、
 *       `GET /api/workbench/sessions/:id/stream`（注入 terminal synced 帧），以及顶栏/侧栏
 *       无副作用的只读端点（profile / metrics / projects / inbox counts / approvals / budget）。
 *     * 非替身：真实生产 JS bundle、真实 React 状态机（`useWorkbenchLiveSession` /
 *       `mergeSyncedDetail`）、真实 EventSource 解析、真实 DOM 渲染。
 *     * 不证明：真 admin-api、真 PG/Redis、真 JWT/SSE ticket 校验、任何落库副作用。
 *       本 spec 只证明「浏览器用户路径上终态不被慢/错 REST 拖住」。
 *
 * ## 复用约定
 *   route/auth 完全沿用 `e2e/workbench-preview.spec.ts`：seedAuth 注入 localStorage
 *   `autoflow-auth`（admin role）与 `autoflow-lang=zh`，统一 `{code,data}` 信封。
 *
 * ## 关键 DOM 口径（生产路径，已用 CodeGraph 核实）
 *   - 工作台改版（commit 525760973）移除了 `WorkbenchTimeline` 的
 *     `.cxwb-timeline-headrow` 状态胶囊，运行态改由 `WorkbenchCenter.tsx:849-868`
 *     的中栏头部 dot pill 表达：`workbench-stream-chip` 的 `aria-label` 在
 *     `isRecoverableStatus(detail.status)` 时含 `t('workbench.session.status.running')`
 *     （zh: 运行中），其内 `workbench-working-indicator` 仅运行态渲染；
 *     终态两者与 `workbench-stop`、runningHint 一并消失。文案字典未变
 *     （shell.zh.ts:506-507 仍为 running=运行中 / succeeded=已完成），
 *     变化的是 DOM 结构与终态不再展示独立状态文字。
 *   - `workbench-stop` 只在 `isRecoverableStatus(detail.status)` 为真时渲染
 *     （WorkbenchComposer.tsx:556 ← WorkbenchPage.tsx:138），终态必须消失。
 *   - `console.wb.runningHint`「Agent 正在执行，可随时停止」同样只在 running 出现。
 *   注意：`workbench-session-status` 所在 WorkbenchSessionPanel **生产零挂载**，
 *   不能作为真浏览器断言点。
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { join } from 'node:path';

const SESSION_ID = 'ses-r244-terminal-sync-0001';
const AT = '2026-11-30T01:00:00.000Z';
const RUNNING = '运行中';
const RUNNING_HINT = 'Agent 正在执行，可随时停止';

type RestMode = 'hang' | 'fail' | 'late-running';

/** bootstrap 首屏=运行中；后续 REST 由用例决定行为。 */
function detailFixture(status: string) {
  return {
    sessionId: SESSION_ID,
    title: '终态同步竞态验收',
    kind: 'chat',
    status,
    steps: [
      { seq: 1, role: 'user', content: '导出上月销售报表', createdAt: AT },
      { seq: 2, role: 'assistant', content: '正在汇总数据…', createdAt: AT },
    ],
    toolCalls: [],
    approvalItems: [],
    artifacts: [],
  };
}

/**
 * 后端权威 `synced` 帧形状对齐 agent-event-stream.service.ts:682-694：
 * 重放后重新 findById 得到 status=succeeded，lastSeq=8，activeStream=false。
 */
const SYNCED_FRAME = [
  'event: synced',
  `data: ${JSON.stringify({
    sessionId: SESSION_ID,
    lastSeq: 8,
    status: 'succeeded',
    activeStream: false,
    hasMore: false,
    truncated: false,
  })}`,
  '',
  '',
].join('\n');

interface Harness {
  detailCalls: () => number;
  streamCalls: () => number;
  /** 放行被 gate 的 stream，使 terminal synced 在受控时刻到达。 */
  releaseStream: () => void;
  /** 放行 hang 模式下挂起的详情 REST（测试收尾用，避免残留 pending route）。 */
  releaseHanging: () => void;
  /** late-running 模式下，滞后 REST 已应答。 */
  lateRestSettled: Promise<void>;
}

async function seedApi(page: Page, mode: RestMode): Promise<Harness> {
  let detailCalls = 0;
  let streamCalls = 0;
  let releaseStream!: () => void;
  let releaseHanging!: () => void;
  let settleLate!: () => void;
  const streamGate = new Promise<void>((resolve) => { releaseStream = resolve; });
  const hangGate = new Promise<void>((resolve) => { releaseHanging = resolve; });
  const lateRestSettled = new Promise<void>((resolve) => { settleLate = resolve; });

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

    // EventSource 建流：受控注入 terminal synced，保证「synced 先到、REST 后到」。
    if (rt === 'eventsource') {
      if (!pathname.endsWith(`/workbench/sessions/${SESSION_ID}/stream`)) return route.continue();
      streamCalls += 1;
      await streamGate;
      return route.fulfill({
        status: 200,
        headers: {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          'access-control-allow-origin': '*',
        },
        // 首条流注入终态帧；若客户端重连，只给注释帧避免重复注入。
        body: streamCalls === 1 ? SYNCED_FRAME : ': keepalive\n\n',
      });
    }
    if (rt !== 'fetch' && rt !== 'xhr') return route.continue();

    // SSE 建连前置：短效票据（fetchSseTicket → POST /auth/sse-ticket）。
    if (pathname.endsWith('/auth/sse-ticket')) {
      return reply(route, {
        ticket: 'r244-e2e-ticket',
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
      });
    }

    // 会话详情：第 1 次是 bootstrap 权威首屏（running）；其余由 synced 之后的用例决定。
    if (pathname.endsWith(`/workbench/sessions/${SESSION_ID}`)) {
      const call = ++detailCalls;
      if (call === 1) return reply(route, detailFixture('running'));
      if (mode === 'fail') {
        return reply(route, { message: 'detail temporarily unavailable' }, 503);
      }
      if (mode === 'hang') {
        // 故意不响应：证明界面终态不是 REST 带回来的。
        await hangGate;
        return reply(route, detailFixture('running'));
      }
      // late-running：REST 成功但滞后，仍报 running，验证不回退。
      await new Promise((resolve) => setTimeout(resolve, 1200));
      settleLate();
      return reply(route, detailFixture('running'));
    }

    // 与 workbench-preview.spec.ts 同口径的无副作用只读端点兜底。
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
  return {
    detailCalls: () => detailCalls,
    streamCalls: () => streamCalls,
    releaseStream,
    releaseHanging,
    lateRestSettled,
  };
}

async function seedAuth(page: Page) {
  await page.goto('/login');
  await page.evaluate(() => {
    localStorage.setItem('autoflow-lang', 'zh');
    localStorage.setItem('autoflow-auth', JSON.stringify({
      state: {
        token: 'e2e-r244-access',
        refreshToken: 'e2e-r244-refresh',
        user: { id: 1, username: 'admin', role: 'admin' },
      },
      version: 0,
    }));
  });
}

const statusPill = (page: Page) => page.getByTestId('workbench-stream-chip');
const workingIndicator = (page: Page) => page.getByTestId('workbench-working-indicator');

/** 终态可观测证据：运行中指示点/停止按钮/runningHint 全部退场（直接由 detail.status 驱动）。 */
async function expectTerminal(page: Page, reason: string) {
  await expect(workingIndicator(page), `${reason}（运行中指示点必须退场）`).toHaveCount(0);
  await expect(page.getByTestId('workbench-stop'), `${reason}（停止按钮必须退场）`).toHaveCount(0);
  await expect(page.getByTestId('workbench-page'), `${reason}（不得残留运行中提示）`)
    .not.toContainText(RUNNING_HINT);
  await expect(statusPill(page), `${reason}（连通 chip 应随终态退出）`).toHaveCount(0);
}

async function shot(page: Page, name: string) {
  const dir = process.env.R244_SHOT_DIR;
  if (!dir) return;
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true });
}

async function openRunningSession(page: Page, mode: RestMode) {
  const harness = await seedApi(page, mode);
  await seedAuth(page);
  await page.goto(`/workbench?session=${SESSION_ID}`);
  await expect(page.getByTestId('workbench-timeline')).toBeVisible({ timeout: 20_000 });
  // 前置事实：bootstrap 详情是 running，用户看到的是「运行中 + 可停止」。
  await expect(statusPill(page), 'bootstrap 必须先把会话显示成运行中').toBeVisible({ timeout: 10_000 });
  expect(await statusPill(page).getAttribute('aria-label'), 'bootstrap 会话状态文案').toContain(RUNNING);
  await expect(workingIndicator(page), 'bootstrap 运行中指示点').toBeVisible();
  await expect(page.getByTestId('workbench-stop')).toBeVisible();
  // SSE 已建连且被 gate 挡住：此时 synced 尚未到达，REST 也尚未被 synced 触发。
  await expect.poll(() => harness.streamCalls(), { timeout: 10_000 }).toBeGreaterThan(0);
  return harness;
}

test('synced 终态先到 + 详情 REST 永久挂起：时间线立即已完成，不显示永久运行中', async ({ page }) => {
  test.info().annotations.push({
    type: 'coverage-gap',
    description:
      '传输层替身（真浏览器 + 真生产 Vite bundle + 真 EventSource 解析），无真 admin-api/PG；'
      + '详情 REST 被 page.route 故意挂起，断言证明终态来自 synced 帧同步阶段而非 REST。',
  });
  const harness = await openRunningSession(page, 'hang');
  try {
    // 受控放行 terminal synced；此后详情 REST 仍永久挂起。
    harness.releaseStream();
    await expectTerminal(page, 'synced 到达后必须立即显示终态，不等 REST');
    await shot(page, 'red-green-hang-terminal');
  } finally {
    harness.releaseHanging();
  }
});

test('synced 终态先到 + 详情 REST 失败(503)：时间线立即已完成', async ({ page }) => {
  test.info().annotations.push({
    type: 'coverage-gap',
    description: '详情 REST 由替身返回 503；不证明后端错误处理，只证明前端 synced 终态不依赖 REST 成功。',
  });
  const harness = await openRunningSession(page, 'fail');
  harness.releaseStream();
  await expectTerminal(page, 'REST 失败时 synced 终态仍须立即上屏');
  await shot(page, 'red-green-fail-terminal');
});

test('迟到 REST 成功仍报 running：终态不得回退为运行中', async ({ page }) => {
  test.info().annotations.push({
    type: 'coverage-gap',
    description:
      '滞后 REST 由替身在 1.2s 后返回 running（stepCount 未前移）；'
      + '断言 mergeSyncedDetail 的 keepLocalTerminal 在真浏览器状态机上生效。',
  });
  const harness = await openRunningSession(page, 'late-running');
  harness.releaseStream();
  await expectTerminal(page, 'synced 到达即终态');
  await harness.lateRestSettled;
  // 迟到 REST 已成功应答（status=running）：终态与停止按钮必须保持不变。
  await expectTerminal(page, '迟到 running 快照不得把已完成打回运行中');
  expect(await harness.detailCalls(), 'synced 之后必须真的发出详情 REST').toBeGreaterThanOrEqual(2);
  await shot(page, 'red-green-late-rest-no-rollback');
});
