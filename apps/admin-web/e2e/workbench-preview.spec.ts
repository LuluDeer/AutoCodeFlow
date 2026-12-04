/**
 * 工作台「方案卡锚点」· 真浏览器 e2e —— 现行唯一主路径（2026-12-01 单流程收口后）
 *
 * GCO 证伪判据（改写后）：
 *   「业务人员不填 cron / UUID / glue，只用一句业务语言 + 一个频率 chip，
 *     就能让方案卡锚点出现在检查面板，且页面全程不出现运行时术语。」
 *
 * ## 为什么不再是旧双轨链路
 *
 * LegacyFlow（goal 输入框 / 执行频率下拉 /「预览方案」/「确认方案」/
 * `workbench-commit-success` / `workbench-confirm-record`）已于 2026-12-01 随
 * `apps/admin-web/src/pages/workbench/LegacyFlow.tsx` 删除而下线，
 * `src/` 内零生产渲染（grep 已确认）：
 *   · `WorkbenchPlanSection`（方案卡 + 确认按钮）仍留在仓库里，但 **WorkbenchPage
 *     不渲染它**，所以「确认方案」按钮的禁用判据在浏览器里已无入口；
 *   · `WorkbenchSubmitSection`（`workbench-commit-success` / 审批状态块）同样只剩
 *     单测直接渲染，页面零挂载。
 *
 * 因此本 spec 断言的是 `WorkbenchPage.handleSend` 这条真实用户路径：
 *   Composer(`workbench-composer-input`) + 频率 chip（`role=group`「执行频率」）
 *     → 发送(`workbench-send`)
 *     → 并行 POST /api/workbench/preview（方案卡锚点）与 POST /api/workbench/chat-sessions
 *     → 检查面板「说明」页签逐字回显 preview 返回的 cardHash / policyGeneration。
 *
 * ⚠️ 验收口径（诚实标注，绝不假装真后端）：
 *   - 真浏览器 DOM：真实 Chromium 渲染真实 SPA（`/workbench`，PrivateRoute 内路由），
 *     所有断言走 DOM innerText / role / data-testid，不用快照。
 *   - 传输层 mock：`page.route` 只拦 fetch/xhr，按 pathname **后缀**分派并返回契约形状
 *     fixture（preview 对齐 `src/api/workbench.ts` 的 `PreviewPlanResult`；
 *     chat-sessions 对齐 `CreateWorkbenchChatSessionResponseDto`；会话详情对齐
 *     `WorkbenchSessionDetail`）。匹配与 `VITE_API_URL_INTERNAL` 形态无关
 *     （'/api' 或绝对 URL 都可命中）；**切勿覆盖 `VITE_API_URL_*` 环境变量**——
 *     一旦把 baseURL 改到别处，后缀匹配会假绿。
 *   - 本 e2e 环境不提供真后端（PG/JWT），故传输层造假；
 *     **验收级别 = 浏览器（传输层 mock）。本 spec 不证明后端真跑，也不证明落库副作用。**
 *   - **已知覆盖缺口**（每例用 `test.info().annotations` 记 `coverage-gap`）：
 *     旧「方案卡 → 确认方案 → 落 SOP 草稿（slug / sopId）」的 UI 入口已下线，前端
 *     再无任何路径发起 `POST /workbench/commit`（`commitPlan` 只被
 *     `useWorkbenchForm.handleConfirm` 调用，而该回调只被未渲染的
 *     `WorkbenchPlanSection` 消费）。落库链路由 admin-api 的
 *     `__tests__/commit.spec.ts` / `commit-approval-status.spec.ts` 覆盖。
 *
 * 登录策略：沿用 e2e/ 既有 seedAuth 约定——localStorage('autoflow-auth') 注入
 *   admin role 会话（RequireAdmin 只认 user.role==='admin'，已有 role 不再拉 profile）。
 * config：playwright.config.ts（testDir './e2e'）。
 */
import { test, expect, type Page } from '@playwright/test';
import {
  sendWorkbenchGoal,
  waitForWorkbench,
  waitForWorkbenchInspector,
  waitForWorkbenchSession,
} from './workbench-legacy.helper';

const GOAL = '每月 5 号导出销售报表';
const CARD_HASH = 'a1b2c3d4e5f60718';
/** preview 返回的策略代际（16 hex）：检查面板必须逐字回显，不截断、不改写。 */
const POLICY_GENERATION = '0f1e2d3c4b5a6978';
/** chat-sessions fixture 产出的会话号（必须与 URL `?session=` / localStorage 一致）。 */
const SESSION_ID = 'ses-e2e-preview-0001';
const AT = '2026-11-30T01:00:00.000Z';
/** 核心证伪词表：这些运行时术语不应出现在业务人员看到的工作台文本里。 */
const RUNTIME_TERMS = ['cron', 'executor', 'uuid', 'glue', 'front-matter'];

interface Check {
  field: string;
  status: 'ok' | 'warn' | 'fail';
  message: string;
}

/** 契约形状 fixture：monthly 的 triggerText 固定为「每月 N 日」（preview-validator.ts 查表）。 */
function previewFixture(overrides: { eligible?: boolean; checks?: Check[] } = {}) {
  const okChecks: Check[] = [
    { field: 'goal', status: 'ok', message: '目标已登记' },
    { field: 'cadence', status: 'ok', message: '触发语句确定性回读：每月 N 日' },
    { field: 'capabilityId', status: 'ok', message: '能力 browser 命中内置白名单' },
    { field: 'budget.maxTurns', status: 'ok', message: '预算 10 步在上限 20 内' },
  ];
  return {
    eligible: overrides.eligible ?? true,
    card: {
      title: `方案卡：${GOAL}`,
      triggerText: '每月 N 日',
      capabilityHints: ['browser'],
      acceptanceText: `完成「${GOAL}」并留存可复核结果。`,
      budget: { maxTurns: 10 },
    },
    checks: overrides.checks ?? okChecks,
    cardHash: CARD_HASH,
    policyGeneration: POLICY_GENERATION,
  };
}

/**
 * 会话详情 fixture。
 *
 * status 取终态 `succeeded`：`useWorkbenchLiveSession` 对终态会话**不建 SSE 也不轮询**，
 * 因此本 spec 的断言不依赖任何计时器，失败可复现。
 */
function sessionDetailFixture() {
  return {
    sessionId: SESSION_ID,
    title: '每月报表导出',
    kind: 'chat',
    status: 'succeeded',
    steps: [
      { seq: 1, role: 'user', content: GOAL, createdAt: AT },
      { seq: 2, role: 'assistant', content: '已登记你的目标。', createdAt: AT },
    ],
    toolCalls: [],
    approvalItems: [],
    artifacts: [],
  };
}

/**
 * 传输层 mock：与 baseURL 形态完全无关。
 * 全部用「resourceType ∈ {fetch,xhr} + pathname 后缀」判定，绝不用 startsWith('/api/')。
 * 静态资源 / document 导航一律 continue，避免把 SPA 自身 mock 掉。
 * reply 统一走前端 client 的 { code, data } 信封（interceptor 自动解包 data）。
 */
async function seedApi(page: Page, fixture: ReturnType<typeof previewFixture>) {
  const previewCalls: Array<{ goal?: string; cadence?: string; params?: unknown }> = [];
  /** 旧「确认方案」链路的端点：现在必须**零调用**（反证入口已下线）。 */
  const commitCalls: Array<{ goal?: string; cadence?: string }> = [];
  const chatCalls: Array<{ prompt?: string; context?: unknown }> = [];
  const reply = (route: import('@playwright/test').Route, data: unknown, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ code: 0, data }) });

  await page.route('**/*', async (route) => {
    const req = route.request();
    const rt = req.resourceType();
    // 仅拦 API 调用；script/stylesheet/image/document（含 SPA 导航、vite 模块）全部放行。
    if (rt !== 'fetch' && rt !== 'xhr') return route.continue();
    const path = new URL(req.url()).pathname;

    if (path.endsWith('/workbench/preview')) {
      if (req.method() !== 'POST') return route.continue();
      previewCalls.push(req.postDataJSON());
      return reply(route, fixture);
    }
    if (path.endsWith('/workbench/commit')) {
      if (req.method() !== 'POST') return route.continue();
      commitCalls.push(req.postDataJSON());
      return reply(route, { sopId: 'sop-e2e-0001', slug: 'workbench-a1b2c3d4', status: 'draft' });
    }
    // 现行主路径的会话创建端点（Composer 发送时并行触发）。
    if (path.endsWith('/workbench/chat-sessions')) {
      if (req.method() !== 'POST') return route.continue();
      chatCalls.push(req.postDataJSON());
      return reply(route, {
        sessionId: SESSION_ID,
        status: 'pending',
        kind: 'chat',
        initialStepPersisted: true,
      });
    }
    // 会话详情按显式 fixture 会话号命中（不吞 /workbench/sessions 列表与其它子路径）。
    if (path.endsWith(`/workbench/sessions/${SESSION_ID}`)) return reply(route, sessionDetailFixture());
    // NotificationBell（MainLayout 顶栏）对 /metrics/failures 的 data 直接 .filter()：
    // 必须是数组，不能用兜底的 {items,total}——否则被 RouteErrorBoundary 拦截成
    // 「list.filter is not a function」，workbench 根本渲染不出来（与 agent-session-journey 同口径）。
    if (path.endsWith('/metrics/failures')) return reply(route, []);
    if (path.endsWith('/projects')) return reply(route, []);
    if (path.endsWith('/auth/profile')) return reply(route, { id: 1, username: 'admin', role: 'admin' });
    if (path.endsWith('/agent/inbox/counts')) {
      return reply(route, {
        pendingApprovals: 0, waitingSessions: 0, stalled: 0, backlogged: 0,
        backlogTruncated: false, deployments: 0, queueStall: 0,
        failedSessions: 0, failedWindowHours: 24, degraded: false,
      });
    }
    if (path.endsWith('/app-deployments/approvals/pending')) return reply(route, { data: [], total: 0 });
    if (path.endsWith('/agent/approvals/pending')) {
      return reply(route, { items: [], total: 0, sessionTotal: 0, returned: 0, truncated: false, degraded: false });
    }
    if (path.endsWith('/sop/clarifications/pending') || path.endsWith('/sop/assignments/lagging')) {
      return reply(route, { items: [], data: [], total: 0, returned: 0, truncated: false, degraded: false });
    }
    if (path.endsWith('/agent/budget')) {
      return reply(route, { maxSteps: 12, maxTokens: 4000, maxToolCalls: 6, wallClockMs: 60_000 });
    }
    // 其余未知 API：安全空集合兜底（不 {items,total} 误伤数组消费者时用不到，上面已列全）。
    return reply(route, { items: [], total: 0 });
  });
  return { previewCalls, commitCalls, chatCalls };
}

async function seedAuth(page: Page) {
  await page.goto('/login');
  await page.evaluate(() => {
    localStorage.setItem('autoflow-lang', 'zh');
    localStorage.setItem('autoflow-auth', JSON.stringify({
      state: {
        token: 'e2e-workbench-access',
        refreshToken: 'e2e-workbench-refresh',
        user: { id: 1, username: 'admin', role: 'admin' },
      },
      version: 0,
    }));
  });
}

async function expectNoRuntimeTerms(page: Page, phase: string) {
  const text = (await page.getByTestId('workbench-page').innerText()).toLowerCase();
  for (const term of RUNTIME_TERMS) {
    expect(text, `${phase}：工作台 DOM 不应出现运行时术语 "${term}"`).not.toContain(term);
  }
}

/**
 * 选频率 chip（替代已下线的 legacy 频率下拉）。
 *
 * 破点：hero 大输入形态在 ≥1280px 宽度把 cadence chips 直接铺在页脚，窄屏则收在
 * 「更多选项」面板里（`workbench-composer-more`）。两种形态都走同一组
 * `role=group`「执行频率」按钮，所以这里先按可见性判断，再决定是否展开面板——
 * 不写死视口宽度，避免换个 viewport 就假红。
 */
async function selectCadence(page: Page, label: string): Promise<void> {
  const group = page.getByRole('group', { name: '执行频率' });
  if ((await group.count()) === 0 || !(await group.first().isVisible())) {
    await page.getByTestId('workbench-composer-more').click();
  }
  const chip = page.getByRole('group', { name: '执行频率' }).getByRole('button', { name: label, exact: true });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(chip, 'cadence chip must reflect the selection').toHaveAttribute('aria-pressed', 'true');
}

/**
 * 业务语言 + 频率 → 方案卡锚点进检查面板；全程无运行时术语。
 *
 * 旧用例（旧双轨）：「业务语言 + monthly 得方案卡，确认落草稿并显示 slug」。
 * 「确认落草稿」在现行主路径**没有任何 UI 入口**，故收敛为等价断言
 * 「方案卡锚点（cardHash / policyGeneration）出现在检查面板」，落草稿缺口显式登记。
 */
test('业务语言 + 每月：Composer 发送后方案卡锚点在检查面板逐字回显（传输层 mock）', async ({ page }) => {
  test.info().annotations.push({
    type: 'coverage-gap',
    description:
      '旧双轨「方案卡 → 确认方案 → 落 SOP 草稿（slug/sopId）」入口已于 2026-12-01 下线：'
      + 'LegacyFlow 删除后 WorkbenchPlanSection / WorkbenchSubmitSection 均不被 WorkbenchPage 渲染，'
      + '前端再无路径发起 POST /api/workbench/commit。本用例因此只断言新主路径可达的一半：'
      + 'Composer 发送 → preview 端点收到 goal/cadence → cardHash/policyGeneration 在检查面板逐字回显；'
      + '「落草稿」由 admin-api 的 commit.spec.ts / commit-approval-status.spec.ts（接口级）覆盖。',
  });

  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));
  const { previewCalls, commitCalls, chatCalls } = await seedApi(page, previewFixture());
  await seedAuth(page);

  await page.goto('/workbench');
  await waitForWorkbench(page);

  // 证伪核心①：发送前，业务字段里没有要求填任何运行时术语。
  await expectNoRuntimeTerms(page, '预览前');
  // 业务语言入口是 Composer 的目标输入 + 执行频率 chip，不是 legacy 的 goal 输入框 + 下拉。
  await expect(page.getByTestId('workbench-composer-input')).toHaveAttribute('placeholder', /目标/);
  // 旧双轨入口已下线：反向断言（正向入口不存在任何生产渲染）。
  await expect(page.getByRole('button', { name: '预览方案' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '确认方案' })).toHaveCount(0);

  await selectCadence(page, '每月');
  const { sessionId } = await sendWorkbenchGoal(page, GOAL);
  // 会话号必须来自传输层的 chat-sessions fixture，证明走的是现行主路径而非旧草稿会话。
  expect(sessionId).toBe(SESSION_ID);
  await expect.poll(() => chatCalls.length).toBe(1);
  // 频率 chip 的选择必须一路带进会话上下文（不是只喂给 preview）。
  expect(chatCalls[0]).toMatchObject({ prompt: GOAL, context: { cadence: 'monthly' } });

  // 方案卡锚点：preview 端点收到的是业务语言 + 选中频率，不是运行时参数。
  await expect.poll(() => previewCalls.length).toBe(1);
  expect(previewCalls[0]).toMatchObject({ goal: GOAL, cadence: 'monthly' });

  await waitForWorkbenchSession(page);
  // 证伪核心②：出锚点后，DOM 文本仍不含任何运行时术语。
  await expectNoRuntimeTerms(page, '预览后');

  // 方案卡锚点在检查面板「说明」页签：cardHash 与策略代际逐字回显（截断/改写即红）。
  await waitForWorkbenchInspector(page);
  await page.getByRole('tab', { name: '说明' }).click();
  const verification = page.getByTestId('workbench-inspector-notes');
  await expect(verification).toContainText(CARD_HASH);
  await expect(verification).toContainText(POLICY_GENERATION);

  // 落草稿入口已下线：页面零提交、零成功面板（缺口见上方 coverage-gap annotation）。
  expect(commitCalls, '旧确认链路已下线，前端不应再发 commit').toHaveLength(0);
  await expect(page.getByTestId('workbench-commit-success')).toHaveCount(0);

  expect(pageErrors.map((e) => e.message)).toEqual([]);
});

/**
 * eligible=false + 一条 fail 核查项：页面不得伪造任何确认/成功面，也不得发写请求。
 *
 * 旧用例（旧双轨）：「eligible=false 时确认按钮禁用」。禁用判据
 * `canConfirm = Boolean(result.eligible) && !hasFail` 仍活在 `useWorkbenchForm`，
 * 但它的消费者 `WorkbenchPlanSection` 已无渲染入口，浏览器内**没有按钮可断言**；
 * 于是保留这一层仍可达的语义（不伪造成功、不发写请求、页面不崩），并把
 * 「按钮禁用判据」本身登记为缺口，交由单测补位。
 */
test('eligible=false 且存在 fail 核查项：页面不伪造确认/成功面，且不发 commit（传输层 mock）', async ({ page }) => {
  test.info().annotations.push({
    type: 'coverage-gap',
    description:
      '旧「确认方案」按钮的禁用判据（useWorkbenchForm.canConfirm = result.eligible && !hasFail）'
      + '在浏览器内已无断言点：唯一消费者 WorkbenchPlanSection 自 2026-12-01 起不被 WorkbenchPage 渲染，'
      + '「确认方案」按钮在生产 DOM 中零出现。本用例因此只断言仍可达的负向语义：'
      + 'eligible=false 的预览不产生任何确认/成功面板、不发 POST /workbench/commit、页面不崩。'
      + '判据本身仍是纯业务规则，需以单测（直接渲染 useWorkbenchForm 或 WorkbenchPlanSection）补位——'
      + '该文件不在本切片写域内。',
  });

  const failedChecks: Check[] = [
    { field: 'goal', status: 'ok', message: '目标已登记' },
    { field: 'cadence', status: 'ok', message: '触发语句确定性回读：每月 N 日' },
    { field: 'capabilityId', status: 'fail', message: '能力不在内置白名单' },
  ];
  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));
  const { previewCalls, commitCalls } = await seedApi(page, previewFixture({ eligible: false, checks: failedChecks }));
  await seedAuth(page);

  await page.goto('/workbench');
  await waitForWorkbench(page);

  await selectCadence(page, '每月');
  await sendWorkbenchGoal(page, GOAL);
  await expect.poll(() => previewCalls.length).toBe(1);
  expect(previewCalls[0]).toMatchObject({ goal: GOAL, cadence: 'monthly' });
  await waitForWorkbenchSession(page);

  // 锚点仍在（fixture 的 cardHash 照常进检查面板），但**有锚点 ≠ 可执行**：
  // eligible=false 不得因此长出任何确认/成功面。
  await waitForWorkbenchInspector(page);
  await page.getByRole('tab', { name: '说明' }).click();
  await expect(page.getByTestId('workbench-inspector-notes')).toContainText(CARD_HASH);

  // 不伪造成功：确认/成功面在现行 DOM 里必须一个都不出现。
  await expect(page.getByTestId('workbench-commit-success')).toHaveCount(0);
  await expect(page.getByTestId('workbench-confirm-record')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '确认方案' })).toHaveCount(0);
  expect(commitCalls, 'eligible=false 时绝不能发写请求').toHaveLength(0);

  // 页面不崩：Composer 仍在，业务用户可以改一句话重试。
  await expect(page.getByTestId('workbench-composer-input')).toBeVisible();
  expect(pageErrors.map((e) => e.message)).toEqual([]);
});
