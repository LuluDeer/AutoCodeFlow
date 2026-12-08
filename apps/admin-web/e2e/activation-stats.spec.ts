/**
 * 能力用量看板 · 真浏览器 e2e（R19 重写，断言对齐当前 `cx-stat` 页面）。
 *
 * GCO 证伪判据：
 *   「统计端点返回的聚合数据能被真实浏览器渲染成三张页级计数 + 两张表；
 *     空数据呈现 Empty，且数字确实跟随接口返回值而不是前端写死」。
 *
 * ⚠️ 验收级别 = 浏览器（传输层 mock，真浏览器 DOM；不证明真后端数据）：
 *   - 真浏览器 DOM：真实 Chromium 渲染真实 SPA（/activation-stats，RequireAdmin
 *     门控，注入 admin role 会话），断言走 data-testid / 表格单元格 / 文案。
 *   - 传输层 mock：`page.route('**'+'/*')` 只拦 fetch/xhr，按 pathname 后缀分派，
 *     响应统一 `{ code: 0, data }` 信封（client interceptor 解包 data）。
 *     `VITE_API_URL_INTERNAL` 为 `/api` 或绝对 URL 都可命中；**切勿覆盖
 *     `VITE_API_URL_*` 环境变量**。
 *   - 本环境不提供真后端（PG/JWT），故传输层造假；本 spec 不证明后端真的产出这些数字。
 *
 * CI 归属：本 spec 只用 page.route 供数，不需要真后端；应加入
 * `scripts/playwright.stub-suite.config.cjs` 的 testMatch（当前由 platform 维护）。
 *
 * 登录策略：沿用 e2e/ 既有 seedAuth 约定——localStorage('autoflow-auth') 注入
 *   admin role 会话（RequireAdmin 只认 user.role==='admin'）。
 * config：默认 baseURL 5177（stub-suite 的 preview 端口）；可用 PLAYWRIGHT_BASE_URL 覆盖。
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import type { QuotaStatusRow } from '../src/api/capability-activation';

test.use({ baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:5177' });

interface StatsFixture {
  total: number;
  byCapability: Array<{
    capabilityKey: string;
    count: number;
    success: number;
    failure: number;
    blocked: number;
  }>;
  byProject: Array<{ projectId: string | null; count: number }>;
}

/** 契约 fixture：逐字段对齐 api/capability-activation.ts 的 ActivationStats。 */
const STATS_FIXTURE: StatsFixture = {
  total: 8,
  byCapability: [
    { capabilityKey: 'workbench.commit', count: 4, success: 2, failure: 1, blocked: 1 },
    { capabilityKey: 'browser.export', count: 4, success: 3, failure: 1, blocked: 0 },
  ],
  byProject: [
    { projectId: 'proj-alpha', count: 3 },
    { projectId: null, count: 3 },
  ],
};

const EMPTY_FIXTURE: StatsFixture = { total: 0, byCapability: [], byProject: [] };

// 对齐 QuotaService.status：金额行的 status 源自次数；计次行省略 unit。
const QUOTA_ROWS: QuotaStatusRow[] = [
  {
    scope: 'project', target: 'proj-alpha', softLimit: 5, hardLimit: 10,
    usage: 3, status: 'ok', windowDays: 30, unit: 'amount', amountHardLimit: 100,
    amount: null, priceReason: 'NO_PROJECT_ATTRIBUTION',
    amountNote: '行级金额归因未实现（无项目/能力级金额），金额硬闸已跳过（未与 0 比较、未作触顶判定）。',
  },
  {
    scope: 'capability', target: 'workbench.commit', softLimit: 4, hardLimit: 10,
    usage: 4, status: 'warn', windowDays: 30,
  },
];

/**
 * 传输层 mock：与 baseURL 形态无关，全部按「resourceType ∈ {fetch,xhr} + pathname 后缀」
 * 判定；静态资源 / document 导航一律 continue，避免把 SPA 自身 mock 掉。
 */
async function seedApi(page: Page, fixture: StatsFixture, quotaRows: QuotaStatusRow[] = []) {
  const statsCalls: Array<{ from?: string; to?: string }> = [];
  const reply = (route: Route, data: unknown, status = 200) =>
    route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify({ code: 0, data }),
    });

  await page.route('**/*', async (route) => {
    const req = route.request();
    const rt = req.resourceType();
    const url = new URL(req.url());
    const path = url.pathname;
    if (rt !== 'fetch' && rt !== 'xhr') {
      return path.startsWith('/api/') ? route.abort() : route.continue();
    }
    if (req.method() !== 'GET') return route.abort();

    if (path.endsWith('/capability-activation/stats')) {
      statsCalls.push({
        from: url.searchParams.get('from') ?? undefined,
        to: url.searchParams.get('to') ?? undefined,
      });
      return reply(route, fixture);
    }
    // 配额状态面板默认随「截至今天」窗口挂载；显式给数组，避免落进通用对象兜底。
    if (path.endsWith('/capability-activation/quota-status')) return reply(route, quotaRows);
    // 顶栏 / 引导组件兜底（沿用 workbench-preview.spec.ts 的 seedApi 口径）：
    // /metrics/failures 的 data 被直接 .filter()，必须是数组，否则顶栏崩溃。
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
    return reply(route, { items: [], total: 0 });
  });
  return { statsCalls };
}

async function seedAuth(page: Page, locale: 'zh' | 'en' = 'zh') {
  await page.goto('/login');
  await page.evaluate((language) => {
    localStorage.setItem('autoflow-lang', language);
    localStorage.setItem('autoflow-auth', JSON.stringify({
      state: {
        token: 'e2e-activation-stats-access',
        refreshToken: 'e2e-activation-stats-refresh',
        user: { id: 1, username: 'admin', role: 'admin' },
      },
      version: 0,
    }));
  }, locale);
}

test('stats 数据由真浏览器渲染成 total=8、能力/项目两张表（传输层 mock）', async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));
  const { statsCalls } = await seedApi(page, STATS_FIXTURE);
  await seedAuth(page);

  await page.goto('/activation-stats');
  const root = page.getByTestId('activation-stats-page');
  await expect(root).toBeVisible();

  // 请求真的发出且只发一次，带近 30 天默认 from/to（ISO 字符串）。
  await expect.poll(() => statsCalls.length).toBe(1);
  const call = statsCalls[0];
  expect(call.from).toBeTruthy();
  expect(call.to).toBeTruthy();
  const fromMs = Date.parse(call.from!);
  const toMs = Date.parse(call.to!);
  expect(Number.isFinite(fromMs)).toBe(true);
  expect(Number.isFinite(toMs)).toBe(true);
  expect(toMs - fromMs).toBeGreaterThan(28 * 86_400_000);
  expect(toMs - fromMs).toBeLessThan(32 * 86_400_000);

  // 核心断言：三张页级计数与 fixture 逐值相等——total 直接取接口 total，
  // 覆盖能力数/覆盖项目数由接口数组长度派生；任一数字写死都会在此转红。
  const totalStat = root.getByTestId('stat-total');
  await expect(totalStat).toHaveText('8');
  await expect(root.getByText('累计激活次数', { exact: true })).toBeVisible();
  await expect(root.getByTestId('stat-capabilities')).toHaveText('2');
  await expect(root.getByTestId('stat-projects')).toHaveText('2');

  // 按能力表：workbench.commit 行 + 4 / 2 / 1 / 1 四态数值。
  const commitRow = root.locator('tr').filter({ hasText: 'workbench.commit' });
  await expect(commitRow).toBeVisible();
  await expect(commitRow.locator('td').nth(1)).toHaveText('4');
  await expect(commitRow.getByText('成功 2', { exact: true })).toBeVisible();
  await expect(commitRow.getByText('失败 1', { exact: true })).toBeVisible();
  await expect(commitRow.getByText('拦截 1', { exact: true })).toBeVisible();

  // 按项目表：proj-alpha + null 映射为「未归属项目」。
  await expect(root.getByText('proj-alpha', { exact: true })).toBeVisible();
  await expect(root.getByText('未归属项目', { exact: true })).toBeVisible();

  expect(pageErrors.map((e) => e.message)).toEqual([]);
});

test('total=0 且两张表为空时真浏览器呈现 Empty 文案（传输层 mock）', async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));
  const { statsCalls } = await seedApi(page, EMPTY_FIXTURE);
  await seedAuth(page);

  await page.goto('/activation-stats');
  const root = page.getByTestId('activation-stats-page');
  await expect(root).toBeVisible();
  await expect.poll(() => statsCalls.length).toBe(1);
  // 同一套 stat-total 断言在 total=0 时也必须跟随接口归零（防写死非零）。
  await expect(root.getByTestId('stat-total')).toHaveText('0');
  await expect(root.getByTestId('stat-capabilities')).toHaveText('0');
  await expect(root.getByTestId('stat-projects')).toHaveText('0');
  await expect(root.getByTestId('activation-empty')).toContainText('暂无能力激活记录，先到工作台提交一个方案');
  await expect(root.locator('table')).toHaveCount(0);

  expect(pageErrors.map((e) => e.message)).toEqual([]);
});

for (const copy of [
  {
    locale: 'zh', unknown: '金额不可判定', skipped: '金额不可得，硬闸已跳过',
    reason: '缺少项目或能力的金额归因', zero: '未与 0 比较', warn: '预警', byCount: '按调用次数判定',
  },
  {
    locale: 'en', unknown: 'Amount unavailable', skipped: 'Amount unavailable — hard gate skipped',
    reason: 'No cost attribution for this project or capability', zero: 'Not compared with zero',
    warn: 'Warning', byCount: 'Based on invocation count',
  },
] as const) {
  test(`quota-status 按需词条解释金额缺口并保留计次判定 [${copy.locale}]`, async ({ page }) => {
    await seedApi(page, STATS_FIXTURE, QUOTA_ROWS);
    await seedAuth(page, copy.locale);
    // 在路由冷启动时观察双语单元的真实响应；静态产物/开发服务器都不写死 hash。
    const [bundle] = await Promise.all([
      page.waitForResponse((res) => /\/(?:assets\/activationStats-[\w-]+\.js|locales\/groups\/bundle\/activationStats\.ts)$/.test(new URL(res.url()).pathname)),
      page.goto('/activation-stats'),
    ]);
    expect(bundle.ok()).toBe(true);

    const root = page.getByTestId('activation-stats-page');
    const countRow = root.getByRole('row').filter({ hasText: 'capability / workbench.commit' });
    await expect(countRow.getByTestId('quota-status-badge')).toHaveText(copy.warn);
    await expect(countRow.getByRole('cell', { name: '4 / 10', exact: true })).toBeVisible();
    await expect(countRow.getByText(copy.byCount, { exact: true })).toBeVisible();

    const amountRow = root.getByRole('row').filter({ hasText: 'project / proj-alpha' });
    await expect(amountRow.getByTestId('quota-status-badge')).toHaveText(copy.unknown);
    await expect(amountRow.getByRole('cell', { name: '—', exact: true })).toBeVisible();
    await expect(amountRow.getByText(copy.skipped, { exact: true })).toBeVisible();
    await expect(amountRow.getByText(copy.reason)).toBeVisible();
    await expect(amountRow.getByText(copy.zero)).toBeVisible();
    await expect(amountRow).not.toContainText(/NO_PROJECT_ATTRIBUTION|零样本或缺价目|No samples or missing price/);
    if (copy.locale === 'en') await expect(amountRow).not.toContainText(/\p{Script=Han}/u);
  });
}
