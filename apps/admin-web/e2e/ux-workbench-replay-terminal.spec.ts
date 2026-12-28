/**
 * 第 246 轮独立浏览器验收 · 工作台 SSE 重放终态与 synced 权威边界
 *
 * ## GCO 证伪判据
 *   「后端先重放 durable `session_finished(status=succeeded)`，再发权威
 *     `synced(status=succeeded)`；若重放终态帧到达就立即关闭 EventSource，
 *     synced 会被 epoch guard 丢弃，它调度的 REST 详情补齐永不发生，
 *     页面只剩 bootstrap 旧快照 + 重放临时文本，权威 conclusion/steps/artifacts 永久丢失。
 *     修复后：重放终态只收敛 status、保持流存活；synced 到达后照常收敛 status +
 *     REST merge，再关闭流，页面最终显示已完成且三类权威数据来自 REST。」
 *
 * ## 验收级别（诚实标注）
 *   - **浏览器级**：真实生产 Vite `vite build` 产物 + `vite preview` 静态服务 +
 *     真实 Chromium（Playwright）渲染真实 SPA；所有断言走 DOM text / data-testid。
 *   - **传输层替身**：`page.route` 只拦 fetch / xhr / eventsource 三类 API 请求，
 *     按 pathname **后缀**分派；document / script / stylesheet / image 一律 continue。
 *     绝不覆盖 `VITE_API_URL_*`（一旦改 baseURL，后缀匹配会假绿）。
 *   - **API 替身边界（明确）**：
 *     * 替身：会话详情 `GET /api/workbench/sessions/:id`（bootstrap 返 running+
 *       旧值；synced 之后按用例返回权威 succeeded+conclusion/artifacts/steps 或保持旧值）、
 *       `POST /api/auth/sse-ticket`、`GET /api/workbench/sessions/:id/stream`
 *       （受控 gate 注入重放 event 帧 + synced 权威帧），以及顶栏/侧栏无副作用只读端点。
 *     * 非替身：真实生产 JS bundle、真实 React 状态机（`useWorkbenchLiveSession` /
 *       `mergeSyncedDetail` / `applyWorkbenchFrame`）、真实 EventSource 解析、真实 DOM 渲染。
 *     * 不证明：真 admin-api、真 PG/Redis、真 JWT/SSE ticket 校验、任何落库副作用。
 *
 * ## 复用约定
 *   route/auth/只读端点口径完全沿用 `e2e/ux-workbench-terminal-sync.spec.ts`：
 *   seedAuth 注入 localStorage `autoflow-auth`（admin role）与 `autoflow-lang=zh`，
 *   统一 `{code,data}` 信封。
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
 *   - `workbench-step`（WorkbenchTimeline.tsx:139）按 seq 渲染步骤正文。
 *   - 终态结论卡片在 `workbench-timeline` 内：role=`结论`、body=conclusion 的 JSON 文本
 *     （WorkbenchTimeline.tsx:487-497，仅 isTerminal 且 conclusion 非空时渲染）。
 *   - `workbench-artifact`（InspectorFacts.tsx:183）按 artifacts 渲染产物名；
 *     工作台改版后检查面板默认收起/折叠，须先点中栏或壳层的「检查面板」入口
 *     打开事实页（见 ensureInspectorFacts）。
 *   - `workbench-stop` 只在可恢复状态渲染，终态必须消失。
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import type { Socket } from 'node:net';
import { join } from 'node:path';

const SESSION_ID = 'ses-r246-replay-terminal-0001';
const AT = '2026-11-30T01:00:00.000Z';
const RUNNING = '运行中';
const RUNNING_HINT = 'Agent 正在执行，可随时停止';

// 三个「只可能来自 REST 补齐」的哨兵值；bootstrap / 重放帧刻意给不同的旧值。
const FINAL_STEP = '权威完整答案R246';
const FINAL_CONCLUSION = '权威结论R246';
const FINAL_ARTIFACT = 'report-r246.txt';
const OLD_STEP = 'bootstrap旧进度R246';
const OLD_ARTIFACT = 'bootstrap-old.txt';
const REPLAY_STEP = '重放临时文本R246';
const LIVE_PROBE = '重放期流存活探针R246';

/** `event: event` 的 durable payload；kind 决定 normalizeDurableEvent 的语义。 */
function eventFrame(seq: number, kind: string, payload: Record<string, unknown>): string {
  return [
    'event: event',
    `data: ${JSON.stringify({
      sessionId: SESSION_ID,
      seq,
      kind,
      payload,
      createdAt: AT,
    })}`,
    '',
  ].join('\n');
}

/** 权威 synced 帧形状对齐 agent-event-stream.service.ts：重放后重新 findById。 */
function syncedFrame(lastSeq: number, status: string): string {
  return [
    'event: synced',
    `data: ${JSON.stringify({
      sessionId: SESSION_ID,
      lastSeq,
      status,
      activeStream: false,
      hasMore: false,
      truncated: false,
    })}`,
    '',
    '',
  ].join('\n');
}

/**
 * 仅重放终态对照用的**分块** SSE 服务：首帧立刻给 durable 终态，之后保持连接
 * 不 EOF（每 1s keepalive），等测试确认终态已上屏后再写带 step 探针的第二帧。
 * 这样「探针是否进 DOM」只取决于 EventSource 是否被重放终态提前关闭，
 * 而不受 buffered body 的 EOF 取消排队帧影响。仍是真 EventSource + 真解析。
 */
function sseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

async function startChunkedReplayServer() {
  let releaseTerminal!: () => void;
  let releaseProbe!: () => void;
  const terminalGate = new Promise<void>((resolve) => { releaseTerminal = resolve; });
  const probeGate = new Promise<void>((resolve) => { releaseProbe = resolve; });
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
    // 首帧也受控：必须等测试确认 bootstrap「运行中」已上屏后才发，
    // 否则终态会抢在 bootstrap 断言之前落地。
    void terminalGate.then(() => {
      if (res.writableEnded) return;
      res.write(sseFrame('event', {
        sessionId: SESSION_ID,
        seq: 4,
        kind: 'session_finished',
        payload: { status: 'succeeded', totalSteps: 3 },
        createdAt: AT,
      }));
    });
    void probeGate.then(() => {
      if (res.writableEnded) return;
      res.write(sseFrame('event', {
        sessionId: SESSION_ID,
        seq: 5,
        kind: 'succeeded',
        payload: { status: 'succeeded', totalSteps: 4 },
        step: { seq: 9, role: 'assistant', content: LIVE_PROBE },
        createdAt: AT,
      }));
    });
    req.on('close', () => clearInterval(keepalive));
    res.on('close', () => clearInterval(keepalive));
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no tcp address for chunked SSE server');
  return {
    url: `http://127.0.0.1:${address.port}/mock-replay-stream`,
    releaseTerminal,
    releaseProbe,
    close: async () => {
      releaseTerminal();
      releaseProbe();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** 重放期两帧：临时步骤 + durable 终态（status 先于 synced 到达）。 */
const REPLAY_FRAMES = [
  eventFrame(3, 'step_appended', {
    stepSeq: 3, role: 'assistant', content: REPLAY_STEP,
  }),
  eventFrame(4, 'session_finished', {
    status: 'succeeded', totalSteps: 3,
  }),
].join('\n');

const AUTHORITATIVE_SYNCED = syncedFrame(4, 'succeeded');

type RestMode = 'authoritative' | 'bootstrap';

/** bootstrap 首屏=运行中+旧值；后续 REST 由用例决定返回权威快照或继续旧值。 */
function detailFixture(mode: RestMode) {
  if (mode === 'authoritative') {
    return {
      sessionId: SESSION_ID,
      title: '重放终态权威补齐验收',
      kind: 'chat',
      status: 'succeeded',
      conclusion: { answer: FINAL_CONCLUSION },
      errorMessage: null,
      waitingFor: null,
      stepCount: 3,
      steps: [
        { seq: 1, role: 'user', content: '导出上月销售报表', createdAt: AT },
        { seq: 2, role: 'assistant', content: OLD_STEP, createdAt: AT },
        { seq: 3, role: 'assistant', content: FINAL_STEP, createdAt: AT },
      ],
      toolCalls: [],
      approvalItems: [],
      artifacts: [{ id: 'r246-a1', name: FINAL_ARTIFACT, size: 12 }],
    };
  }
  return {
    sessionId: SESSION_ID,
    title: '重放终态权威补齐验收',
    kind: 'chat',
    status: 'running',
    conclusion: null,
    errorMessage: null,
    waitingFor: null,
    stepCount: 2,
    steps: [
      { seq: 1, role: 'user', content: '导出上月销售报表', createdAt: AT },
      { seq: 2, role: 'assistant', content: OLD_STEP, createdAt: AT },
    ],
    toolCalls: [],
    approvalItems: [],
    artifacts: [{ id: 'r246-old', name: OLD_ARTIFACT, size: 3 }],
  };
}

interface Harness {
  detailCalls: () => number;
  streamCalls: () => number;
  /** 放行被 gate 的 stream，使重放帧 / synced 在受控时刻到达。 */
  releaseStream: () => void;
}

async function seedApi(
  page: Page,
  mode: RestMode,
  streamFrames: string,
  sseUrl?: string,
): Promise<Harness> {
  let detailCalls = 0;
  let streamCalls = 0;
  let releaseStream!: () => void;
  const streamGate = new Promise<void>((resolve) => { releaseStream = resolve; });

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

    // EventSource 建流：受控注入「重放终态 → synced」两阶段帧。
    if (rt === 'eventsource') {
      if (!pathname.endsWith(`/workbench/sessions/${SESSION_ID}/stream`)) return route.continue();
      streamCalls += 1;
      // 分块对照：把这条 SSE 请求代理到测试内的真 TCP 服务（仍由浏览器真 EventSource 解析）。
      if (sseUrl) return route.continue({ url: sseUrl });
      await streamGate;
      return route.fulfill({
        status: 200,
        headers: {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          'access-control-allow-origin': '*',
        },
        // 首条流注入用例帧；若客户端随后因 EOF/轮询重建，只给 keepalive。
        body: streamCalls === 1 ? streamFrames : ': keepalive\n\n',
      });
    }
    if (rt !== 'fetch' && rt !== 'xhr') return route.continue();

    // SSE 建连前置：短效票据（fetchSseTicket → POST /auth/sse-ticket）。
    if (pathname.endsWith('/auth/sse-ticket')) {
      return reply(route, {
        ticket: 'r246-e2e-ticket',
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
      });
    }

    // 会话详情：第 1 次是 bootstrap 权威首屏（running + 旧值）；其余由用例决定。
    if (pathname.endsWith(`/workbench/sessions/${SESSION_ID}`)) {
      const call = ++detailCalls;
      return reply(route, detailFixture(call === 1 ? 'bootstrap' : mode));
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
  return { detailCalls: () => detailCalls, streamCalls: () => streamCalls, releaseStream };
}

async function seedAuth(page: Page) {
  await page.goto('/login');
  await page.evaluate(() => {
    localStorage.setItem('autoflow-lang', 'zh');
    localStorage.setItem('autoflow-auth', JSON.stringify({
      state: {
        token: 'e2e-r246-access',
        refreshToken: 'e2e-r246-refresh',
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
  if (await statusPill(page).count() > 0) {
    expect(await statusPill(page).getAttribute('aria-label') ?? '', `${reason}（状态标签不得再含运行中）`)
      .not.toContain(RUNNING);
  }
}

/** 检查面板在新壳层默认收起/可折叠；打开事实页以断言产物。 */
async function ensureInspectorFacts(page: Page) {
  if (await page.getByTestId('workbench-artifact').count() > 0) return;
  const centerToggle = page.getByTestId('workbench-center-inspector-toggle');
  const shellToggle = page.getByTestId('workbench-inspector-toggle');
  if (await centerToggle.isVisible().catch(() => false)) await centerToggle.click();
  else if (await shellToggle.isVisible().catch(() => false)) await shellToggle.click();
  const expand = page.getByTestId('workbench-inspector-expand');
  if (await expand.isVisible().catch(() => false)) await expand.click();
  await expect(page.getByTestId('workbench-inspector-facts')).toBeVisible({ timeout: 10_000 });
}

const conclusionBody = (page: Page) =>
  page.getByTestId('workbench-timeline')
    .locator('.cxwb-msg')
    .filter({ hasText: '结论' })
    .locator('.cxwb-msg-body');

async function shot(page: Page, name: string) {
  const dir = process.env.R246_SHOT_DIR;
  if (!dir) return;
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true });
}

async function openRunningSession(page: Page, mode: RestMode, frames: string, sseUrl?: string) {
  const harness = await seedApi(page, mode, frames, sseUrl);
  await seedAuth(page);
  await page.goto(`/workbench?session=${SESSION_ID}`);
  await expect(page.getByTestId('workbench-timeline')).toBeVisible({ timeout: 20_000 });
  // 前置事实：bootstrap 详情是 running + 旧值，用户看到「运行中 + 可停止」+ 旧产物。
  await expect(statusPill(page), 'bootstrap 必须先把会话显示成运行中').toBeVisible({ timeout: 10_000 });
  expect(await statusPill(page).getAttribute('aria-label'), 'bootstrap 会话状态文案').toContain(RUNNING);
  await expect(workingIndicator(page), 'bootstrap 运行中指示点').toBeVisible();
  await expect(page.getByTestId('workbench-stop')).toBeVisible();
  await ensureInspectorFacts(page);
  await expect(page.getByTestId('workbench-artifact').filter({ hasText: OLD_ARTIFACT })).toBeVisible();
  await expect(page.getByTestId('workbench-timeline'), 'bootstrap 不应有权威步骤').not.toContainText(FINAL_STEP);
  await expect.poll(() => harness.streamCalls(), { timeout: 10_000 }).toBeGreaterThan(0);
  return harness;
}

test('重放终态 → synced 权威帧 → REST 补齐：最终已完成且结论/步骤/产物来自 REST', async ({ page }) => {
  test.info().annotations.push({
    type: 'coverage-gap',
    description:
      '传输层替身（真浏览器 + 真生产 Vite bundle + 真 EventSource 解析），无真 admin-api/PG；'
      + '重放终态帧与 synced 同一条流按序注入，断言权威 conclusion/steps/artifacts 只能由 synced 调度的 REST 带回。',
  });
  const harness = await openRunningSession(page, 'authoritative', `${REPLAY_FRAMES}\n${AUTHORITATIVE_SYNCED}`);
  try {
    harness.releaseStream();
    // 终态由重放帧先收敛；此时 REST 补齐尚未落地。
    await expectTerminal(page, '重放终态帧必须先收敛 status');

    // 权威数据只能来自 synced 之后的 REST：步骤、结论、产物三项都带独立哨兵值。
    const timeline = page.getByTestId('workbench-timeline');
    await expect(timeline, '权威步骤必须来自 REST 补齐').toContainText(FINAL_STEP, { timeout: 8_000 });
    await expect(conclusionBody(page), '结论必须来自 REST 补齐').toContainText(FINAL_CONCLUSION, { timeout: 8_000 });
    await expect(
      page.getByTestId('workbench-artifact').filter({ hasText: FINAL_ARTIFACT }),
      '产物必须来自 REST 补齐',
    ).toBeVisible({ timeout: 8_000 });

    // 旧值不得残留：bootstrap 旧产物消失，重放临时文本被 REST 权威 steps 覆盖。
    await expect(page.getByTestId('workbench-artifact').filter({ hasText: OLD_ARTIFACT })).toHaveCount(0);
    await expect(timeline, '重放临时文本不得留在终态时间线').not.toContainText(REPLAY_STEP);
    await expect(timeline, '终态后不应显示运行中提示').not.toContainText(RUNNING_HINT);
    expect(await harness.detailCalls(), 'synced 之后必须真的发出详情 REST').toBeGreaterThanOrEqual(2);

    await shot(page, 'green-replay-synced-rest-complete');
  } finally {
    // 无挂起 gate 时保持为空操作，仅保证异常路径不残留 route。
  }
});

test('仅重放终态、synced 未到：后续重放期终态帧仍被处理，流未提前关闭', async ({ page }) => {
  test.info().annotations.push({
    type: 'coverage-gap',
    description:
      '对照用例：分块 SSE 先给 durable 终态，保持连接不 EOF，测试确认终态上屏后再发'
      + '另一个 REPLAY_TERMINAL_KINDS 帧（带 step 探针）；探针进 DOM 证明 EventSource 未在'
      + '第一个终态帧上被关闭。REST 始终返旧值，任何权威哨兵出现都算失败。',
  });
  const chunked = await startChunkedReplayServer();
  let harness: Awaited<ReturnType<typeof openRunningSession>> | undefined;
  try {
    harness = await openRunningSession(page, 'bootstrap', '', chunked.url);
    // bootstrap 运行中已上屏；现在才让后端重放 durable 终态帧。
    chunked.releaseTerminal();
    await expectTerminal(page, '重放终态帧先收敛 status');
    // 此刻流仍存活且 synced 未到：放行探针帧。旧实现已在终态帧上 close EventSource，
    // 这一帧永远收不到；修复后应落进真实 DOM。
    chunked.releaseProbe();
    await expect(
      page.getByTestId('workbench-step').filter({ hasText: LIVE_PROBE }),
      'synced 未到时流不得被重放终态提前关闭',
    ).toHaveCount(1, { timeout: 8_000 });
    // REST 替身始终返回 bootstrap 旧值：不得出现任何只有权威快照才有的内容。
    const pageText = await page.getByTestId('workbench-page').innerText();
    expect(pageText).not.toContain(FINAL_STEP);
    expect(pageText).not.toContain(FINAL_CONCLUSION);
    expect(pageText).not.toContain(FINAL_ARTIFACT);
    expect(await harness.detailCalls(), '无 synced 时不应触发权威 REST 补齐').toBeGreaterThanOrEqual(1);
    await shot(page, 'green-replay-only-stream-stays-open');
  } finally {
    await chunked.close();
  }
});
