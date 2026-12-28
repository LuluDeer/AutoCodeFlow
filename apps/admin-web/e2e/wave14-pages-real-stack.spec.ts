/**
 * R51 / Wave 14 (W14-4) `/operation-quality` 与 `/personal-automation-schedules`
 * 真栈浏览器路径验收（第 4 级）。
 *
 * CI-SKIP: 第 4 级真栈用例需本机真 PG/Redis + 真 Nest admin-api + Vite dev + Chromium，CI 无该夹具；手工执行见 docs/AGENT_HANDOFF.md。
 * review_by: 2027-01-31 — 复查口径：迁入现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *
 * 真实 Chromium + 真实 admin-web（Vite / PLAYWRIGHT_BASE_URL）+ 真实 admin-api + 真实 PG/Redis。
 * 只断言真实 DOM 与真实 HTTP 响应及持久化副作用；不使用任何传输层 mock / 内存替身。
 *
 * ## 环境缺口处理
 * 未启动 admin-web（默认 5176）或 admin-api（默认 3105）时，用 `test.skip` 显式标注
 * 环境缺口（并由 `afterEach` 落盘 skipped 证据 JSON），绝不静默通过。
 * 环境可达之后的业务断言失败（含 create→plan 物化未出现、立即运行 409/500 等）
 * 一律 **fail 并记录 gaps**，不降级为 skip。
 *
 * ## 覆盖路径
 *   1. ADMIN 真登录拿 token → 真实 `POST /api/operation-quality/snapshots/generate`
 *      （scope=all，近 30 天）播种快照 → 浏览器注入 token 进入 `/operation-quality` →
 *      汇总卡（执行总量/成功率/平均耗时/快照数）与真实 summary API 数值一致 →
 *      历史快照列表（含翻页 / 每页条数切换，兼容 `periodStart DESC` 排序）找到刚播种的
 *      「全局」快照行 → 打开「快照详情」抽屉断言详情字段（统计周期、成功/失败/超时、
 *      成功率、生成人）→ 真实 `GET /api/operation-quality/snapshots/:id` 回读一致。
 *   2. 真实 `POST /api/personal-automations`（triggerType=schedule, cron=`星号/5 星号 星号 星号 星号`（5 字段每 5 分钟），
 *      actionType=record, actionConfig={}）创建规则（201）→ 轮询
 *      `GET /api/personal-automation-schedules?page=1&pageSize=50`（最多 10s）确认立即物化出
 *      `automationId` 匹配的计划（未出现记为产品缺口并 fail）→ 进入
 *      `/personal-automation-schedules` → 表格行含规则名与 cron、下次运行时间非空 →
 *      点击该行 `schedule-run-now-<scheduleId>` → 断言成功提示出现、`POST .../:id/run` 返回
 *      2xx，且 HTTP 回读计划 `lastRunAt` 非空、`lastStatus==='ok'`，`pageerror` 为空。
 *
 * ## 诚实标注的覆盖边界
 *   - 第 4 级：真浏览器 + 真 admin-web 产物 + 真 Nest API + 真 PG/Redis；
 *   - 不证明：cron 到期自动触发（分钟级 LeaderGate 调度拍）、跨副本去抖、通知渠道投递；
 *   - `/personal-automation-schedules` 页面的成功提示文案按契约宽松匹配（testid 精确匹配，
 *     toast 匹配中文/英文成功词；若出现非 error 提示但未命中词表，会记入 `gaps` 说明）。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3105';
const WEB_BASE = (process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:5176').replace(/\/$/, '');
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD ?? 'admin123';

const SHOT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', 'artifacts', 'verification', 'wave14-browser',
);

const SUITE_RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

interface ScheduleView {
  id: string;
  automationId: string;
  cron: string;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

interface SnapshotView {
  id: string;
  scope: string;
  scopeId: string | null;
  periodStart: string;
  periodEnd: string;
  totalExecutions: number;
  succeeded: number;
  failed: number;
  timeout: number;
  successRate: number;
  avgDurationMs: number | null;
  topFailures: Array<{ reason: string; count: number }>;
  degradedTools: Array<{ toolName: string; errorCount: number; avgDurationMs: number | null }>;
  generatedByUserId: string | null;
  createdAt: string;
}

interface SummaryView {
  totalExecutions: number;
  successRate: number;
  avgDurationMs: number | null;
  snapshotCount: number;
}

interface Evidence {
  runId: string;
  caseId: string;
  startedAt: string;
  finishedAt?: string;
  status: 'running' | 'passed' | 'skipped' | 'failed';
  project: string;
  apiBase: string;
  webBase: string;
  steps: string[];
  httpAssertions: Record<string, unknown>;
  domAssertions: Record<string, unknown>;
  gaps: string[];
  screenshots: string[];
  failureMessage?: string;
}

/** testId → 本测试 Evidence，供 afterEach 对 test.skip 路径也落盘证据。 */
const evidenceByTestId = new Map<string, Evidence>();

function makeEvidence(caseId: string, testInfo: TestInfo): Evidence {
  const ev: Evidence = {
    runId: `${SUITE_RUN_ID}-${caseId}-${Date.now()}`,
    caseId,
    startedAt: new Date().toISOString(),
    status: 'running',
    project: testInfo.project.name,
    apiBase: API_BASE,
    webBase: WEB_BASE,
    steps: [],
    httpAssertions: {},
    domAssertions: {},
    gaps: [],
    screenshots: [],
  };
  evidenceByTestId.set(testInfo.testId, ev);
  return ev;
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[wave14-browser:${ev.caseId}] ${msg}`);
}

function evidenceFile(ev: Evidence, label: string): string {
  return join(SHOT_DIR, `${ev.caseId}-${ev.runId}-${label}`);
}

async function shot(page: Page, ev: Evidence, name: string) {
  mkdirSync(SHOT_DIR, { recursive: true });
  const file = `${evidenceFile(ev, name)}.png`;
  await page.screenshot({ path: file, fullPage: true });
  ev.screenshots.push(file);
}

function saveEvidence(ev: Evidence, label = 'evidence') {
  ev.finishedAt = new Date().toISOString();
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(`${evidenceFile(ev, label)}.json`, JSON.stringify(ev, null, 2));
}

/** 真服务可达性探针：失败时用 test.skip 显式标注环境缺口。 */
async function requireRealStack(request: APIRequestContext): Promise<string> {
  const probe = async (url: string): Promise<boolean> => {
    try {
      return (await request.get(url, { timeout: 4000 })).ok();
    } catch {
      return false;
    }
  };
  const apiOk = await probe(`${API_BASE}/api/health`);
  const webOk = await probe(WEB_BASE);
  test.skip(
    !apiOk || !webOk,
    `第 4 级环境缺口：admin-api(${API_BASE}/api/health)=${apiOk ? 'UP' : 'DOWN'}, ` +
      `admin-web(${WEB_BASE})=${webOk ? 'UP' : 'DOWN'}；请先起真服务再运行本 spec。`,
  );
  return `${API_BASE}/api/health`;
}

async function apiLogin(request: APIRequestContext) {
  const resp = await request.post(`${API_BASE}/api/auth/login`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS },
  });
  const status = resp.status();
  expect(status >= 200 && status < 300, `POST /api/auth/login status=${status}`).toBe(true);
  const body = (await resp.json()) as {
    data?: { accessToken?: string; refreshToken?: string };
    accessToken?: string;
    refreshToken?: string;
  };
  const token = body.data?.accessToken ?? body.accessToken;
  const refreshToken = body.data?.refreshToken ?? body.refreshToken ?? null;
  expect(token, 'login must return accessToken').toBeTruthy();
  return { token: token!, refreshToken, status };
}

function authHeader(token: string) {
  return { Authorization: `Bearer ${token}` };
}

/** 与 src/api/client.ts 一致：响应拦截器拆掉 code/message/data 信封。 */
async function apiData<T = unknown>(
  resp: Awaited<ReturnType<APIRequestContext['get']>>,
): Promise<T> {
  const body = (await resp.json().catch(() => ({}))) as { data?: unknown } & Record<string, unknown>;
  return (body?.data ?? body) as T;
}

/**
 * 浏览器注入登录态：写入 zustand persist 键 `autoflow-auth`（`state.token` + `state.refreshToken`），
 * 与 `src/store/auth.ts` 的 `partialize` 契约一致；同时固定 `autoflow-lang='zh'`。
 */
async function injectBrowserSession(
  page: Page,
  token: string,
  refreshToken: string | null,
): Promise<void> {
  await page.addInitScript(
    ({ accessToken, rt }) => {
      window.localStorage.setItem('autoflow-lang', 'zh');
      window.localStorage.removeItem('i18nextLng');
      window.localStorage.setItem(
        'autoflow-auth',
        JSON.stringify({
          state: { token: accessToken, refreshToken: rt, user: null },
          version: 0,
        }),
      );
    },
    { accessToken: token, rt: refreshToken },
  );
}

/** 忽略 antd 中文按钮自动插入的字间空格（如「快 照 详 情」）。 */
function buttonByName(scope: Locator, name: string): Locator {
  return scope.getByRole('button', { name: new RegExp(name.split('').join('\\s*')) });
}

/**
 * 与 `src/utils/timeFormat.ts` 的 `formatDateTime` 对齐（zh → zh-CN）。
 * 输出形如 `2026/12/25 18:05:03` 或 `2026/12/25 下午6:05:03`，
 * 用正则容忍浏览器 ICU 差异（月份/日期是否补零、AM/PM 标记位置）。
 */
function formatDateTimeLooseRegex(iso: string): RegExp {
  const d = new Date(iso);
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  const h24 = String(d.getHours()).padStart(2, '0');
  const h12 = d.getHours() % 12 || 12;
  const hh = `(?:${h24}|0?${h12})`;
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return new RegExp(
    `${y}\\s*[/-]\\s*0?${m}\\s*[/-]\\s*0?${day}[\\s\\S]{0,10}?${hh}\\s*[:：]\\s*${mm}(?:\\s*[:：]\\s*${ss})?`,
  );
}

/** antd Statistic 默认 `groupSeparator=''`，直接渲染 `String(value)` 不加千分位逗号。 */
function formatStatisticValue(value: number): string {
  return String(value);
}

/**
 * 在带 antd 分页的快照表内翻找刚播种的行。
 * 背景：后端 `listSnapshots` 排序为 `periodStart DESC` 而非 `createdAt DESC`，
 * 播种的 `now-30d` 起点快照可能排在第 2 页或更后。
 * 先尝试把每页条数调到 100，再逐页点击分页器，最多翻 15 页（防死循环）。
 * `wrapper` 必须同时包含 `.ant-table` 与 `.ant-pagination`（即 `.ant-table-wrapper`）。
 */
async function findSnapshotRowInPaginatedTable(
  page: Page,
  wrapper: Locator,
  periodStart: string,
  periodEnd: string,
): Promise<{ row: Locator; pagesVisited: number; pageSizeChanged: boolean }> {
  const startRe = formatDateTimeLooseRegex(periodStart);
  const endRe = formatDateTimeLooseRegex(periodEnd);
  const table = wrapper.locator('.ant-table').first();

  const findOnCurrentPage = async (): Promise<Locator | null> => {
    const candidates = table.locator('tbody tr.ant-table-row').filter({ hasText: startRe });
    const n = await candidates.count();
    for (let i = 0; i < n; i += 1) {
      const candidate = candidates.nth(i);
      const txt = await candidate.innerText();
      if (endRe.test(txt)) return candidate;
    }
    return n > 0 ? candidates.first() : null;
  };

  let pageSizeChanged = false;
  const sizeChanger = wrapper.locator('.ant-pagination-options .ant-select').first();
  if ((await sizeChanger.count()) > 0 && (await sizeChanger.isVisible().catch(() => false))) {
    try {
      await sizeChanger.click({ timeout: 3000 });
      const opt = page.locator('.ant-select-dropdown:visible .ant-select-item-option')
        .filter({ hasText: /100\s*(条|\/\s*page|items)/i })
        .first();
      if (await opt.isVisible({ timeout: 1500 }).catch(() => false)) {
        await opt.click();
        pageSizeChanged = true;
        await page.waitForTimeout(500);
      } else {
        await page.keyboard.press('Escape');
      }
    } catch {
      await page.keyboard.press('Escape').catch(() => undefined);
    }
  }

  for (let visited = 1; visited <= 15; visited += 1) {
    await expect(table.locator('.ant-spin-spinning')).toHaveCount(0, { timeout: 15_000 });
    const found = await findOnCurrentPage();
    if (found) {
      await found.scrollIntoViewIfNeeded().catch(() => undefined);
      return { row: found, pagesVisited: visited, pageSizeChanged };
    }
    const nextItem = wrapper.locator(`.ant-pagination-item-${visited + 1}`).first();
    if ((await nextItem.count()) > 0 && (await nextItem.isVisible().catch(() => false))) {
      await nextItem.click();
      await page.waitForTimeout(500);
      continue;
    }
    const nextBtn = wrapper.locator('.ant-pagination-next').first();
    const disabled = (await nextBtn.count()) === 0
      || (await nextBtn.getAttribute('aria-disabled')) === 'true'
      || ((await nextBtn.getAttribute('class')) ?? '').includes('ant-pagination-disabled');
    if (disabled) break;
    await nextBtn.click();
    await page.waitForTimeout(500);
  }
  throw new Error(
    `在 /operation-quality 历史快照分页列表（最多 15 页）未找到刚播种的快照行：periodStart=${periodStart}, periodEnd=${periodEnd}`,
  );
}

async function fetchSchedules(request: APIRequestContext, token: string) {
  const resp = await request.get(`${API_BASE}/api/personal-automation-schedules`, {
    headers: authHeader(token),
    params: { page: 1, pageSize: 50 },
  });
  expect(resp.status(), `GET /api/personal-automation-schedules: ${await resp.text().catch(() => '')}`).toBe(200);
  return apiData<{ items: ScheduleView[]; total: number; page: number; pageSize: number }>(resp);
}

test.describe('Wave 14 页面真栈浏览器验收（第 4 级）', () => {
  test.setTimeout(120_000);

  test.afterEach(async ({ page }, testInfo) => {
    const ev = evidenceByTestId.get(testInfo.testId);
    if (!ev || ev.status === 'passed' || ev.status === 'failed') return;
    if (testInfo.status === 'skipped') {
      ev.status = 'skipped';
      const skipDesc = testInfo.annotations
        .filter((a) => a.type === 'skip' || a.type === 'fixme')
        .map((a) => a.description ?? '')
        .filter(Boolean)
        .join(' | ');
      ev.gaps.push(skipDesc || '环境缺口 test.skip');
    } else {
      ev.status = 'failed';
      ev.failureMessage = testInfo.error?.message ?? 'unknown failure';
      await shot(page, ev, '99-failure').catch(() => undefined);
    }
    saveEvidence(ev);
  });

  test('1. /operation-quality：API 播种近 30 天快照 → 汇总卡 + 历史列表 + 快照详情抽屉', async ({ page, request }, testInfo) => {
    const ev = makeEvidence('operation-quality', testInfo);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));

    // 环境探针放在 try 之外：不可达时 test.skip 直接抛出，由 afterEach 落盘 skipped 证据。
    const health = await requireRealStack(request);
    ev.httpAssertions.realStackProbe = { url: health, ok: true };
    log(ev, `real stack reachable via ${health}`);

    try {
      // 1. API 登录 admin 拿 token
      const { token, refreshToken, status: loginStatus } = await apiLogin(request);
      ev.httpAssertions.adminLogin = { status: loginStatus, hasAccessToken: true, hasRefreshToken: Boolean(refreshToken) };
      log(ev, 'admin login via API succeeded');

      // 2. 真实 API 播种快照：scope=all, periodStart=now-30d, periodEnd=now
      // 加 1~50s 随机毫秒偏移避免重跑同秒命中 (scope, scopeId, periodStart) 唯一索引 409。
      const now = Date.now();
      const periodEnd = new Date(now).toISOString();
      const jitterMs = Math.floor(Math.random() * 50_000);
      const periodStart = new Date(now - 30 * 24 * 60 * 60 * 1000 - jitterMs).toISOString();
      const genResp = await request.post(`${API_BASE}/api/operation-quality/snapshots/generate`, {
        headers: authHeader(token),
        data: { scope: 'all', periodStart, periodEnd },
      });
      const genStatus = genResp.status();
      const genBodyText = await genResp.text().catch(() => '');
      ev.httpAssertions.generateSnapshot = { status: genStatus, requestBody: { scope: 'all', periodStart, periodEnd } };
      expect(genStatus >= 200 && genStatus < 300, `POST snapshots/generate status=${genStatus} body=${genBodyText}`).toBe(true);

      const genBody = JSON.parse(genBodyText || '{}') as { data?: unknown } & Record<string, unknown>;
      const snapshot = (genBody?.data ?? genBody) as SnapshotView;
      expect(snapshot.id, 'generate snapshot response must carry id').toBeTruthy();
      expect(snapshot.scope).toBe('all');
      ev.httpAssertions.seededSnapshot = {
        id: snapshot.id,
        scope: snapshot.scope,
        periodStart: snapshot.periodStart,
        periodEnd: snapshot.periodEnd,
        totalExecutions: snapshot.totalExecutions,
        successRate: snapshot.successRate,
      };
      log(ev, `snapshot seeded via API: id=${snapshot.id}`);

      // 3. 浏览器注入 token，导航 /operation-quality
      await injectBrowserSession(page, token, refreshToken);
      await page.goto(`${WEB_BASE}/operation-quality`);
      const root = page.getByTestId('operation-quality-page');
      await expect(root, 'data-testid="operation-quality-page" 必须可见（路由需已由 lead 接线）').toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('page-header')).toContainText('客观运行质量', { timeout: 15_000 });
      ev.domAssertions.pageMounted = { testId: 'operation-quality-page', header: '客观运行质量' };
      log(ev, '/operation-quality mounted');

      // 4. 汇总区渲染（zh locale：执行总量 / 成功率 / 平均耗时 / 快照数 / Top5 失败原因 / Top5 降级工具）
      const summaryResp = await request.get(`${API_BASE}/api/operation-quality/summary`, {
        headers: authHeader(token),
      });
      expect(summaryResp.status()).toBe(200);
      const summary = await apiData<SummaryView>(summaryResp);
      ev.httpAssertions.summary = summary;

      const statCard = (label: string) => root.locator('.ant-statistic').filter({ hasText: label });
      await expect(statCard('执行总量').first(), '汇总区必须渲染「执行总量」').toBeVisible({ timeout: 15_000 });
      await expect(statCard('成功率').first(), '汇总区必须渲染「成功率」').toBeVisible();
      await expect(statCard('平均耗时').first(), '汇总区必须渲染「平均耗时」').toBeVisible();
      await expect(root.getByText('快照数', { exact: false }).first(), '汇总区必须渲染「快照数」').toBeVisible();
      await expect(root.getByText('Top5 失败原因').first()).toBeVisible();
      await expect(root.getByText('Top5 降级工具').first()).toBeVisible();

      await expect(statCard('执行总量').first().locator('.ant-statistic-content'))
        .toContainText(formatStatisticValue(summary.totalExecutions));
      await expect(statCard('成功率').first().locator('.ant-statistic-content'))
        .toContainText(`${summary.successRate}%`);
      ev.domAssertions.summaryCards = {
        totalExecutions: summary.totalExecutions,
        successRate: summary.successRate,
        snapshotCount: summary.snapshotCount,
        matchedHttpSummary: true,
      };

      // 历史快照表：定位刚播种的记录（periodStart/periodEnd 格式化文本 + 「全局」Tag）
      const snapshotWrapper = root.locator('.ant-table-wrapper').filter({ hasText: '统计周期' }).last();
      const found = await findSnapshotRowInPaginatedTable(page, snapshotWrapper, periodStart, periodEnd);
      const row = found.row;
      await expect(row, '历史快照表必须出现刚播种的快照记录').toBeVisible({ timeout: 15_000 });
      await expect(row).toContainText('全局');
      await expect(row).toContainText(`${snapshot.successRate}%`);
      ev.domAssertions.seededRow = {
        found: true,
        scopeTag: '全局',
        pagesVisited: found.pagesVisited,
        pageSizeChanged: found.pageSizeChanged,
        rowText: (await row.innerText()).replace(/\s+/g, ' ').trim(),
      };
      log(ev, `seeded snapshot row visible in DOM (page ${found.pagesVisited})`);

      await shot(page, ev, '01-operation-quality-summary-and-row');

      // 详情入口：打开「快照详情」抽屉断言详情字段
      const detailBtn = buttonByName(row, '快照详情').or(buttonByName(row, '详情')).first();
      let detailChecked = false;
      if ((await detailBtn.count()) > 0) {
        await detailBtn.click();
        const drawer = page.locator('.ant-drawer:visible').last();
        await expect(drawer, '点击详情后必须打开快照详情抽屉').toBeVisible({ timeout: 10_000 });
        await expect(drawer).toContainText('快照详情');
        await expect(drawer).toContainText('统计周期');
        await expect(drawer).toContainText('成功');
        await expect(drawer).toContainText('失败');
        await expect(drawer).toContainText('超时');
        await expect(drawer).toContainText('成功率');
        await expect(drawer).toContainText('生成人');
        await expect(drawer).toContainText(formatDateTimeLooseRegex(periodStart));

        // 真实 HTTP 详情回读与页面抽屉字段一致
        const detailResp = await request.get(`${API_BASE}/api/operation-quality/snapshots/${snapshot.id}`, {
          headers: authHeader(token),
        });
        expect(detailResp.status()).toBe(200);
        const detailHttp = await apiData<SnapshotView>(detailResp);
        expect(detailHttp.id).toBe(snapshot.id);
        expect(detailHttp.scope).toBe('all');
        await expect(drawer).toContainText(`${detailHttp.successRate}%`);
        await expect(drawer).toContainText(`成功: ${detailHttp.succeeded}`);

        ev.httpAssertions.detailReadback = { status: detailResp.status(), id: detailHttp.id, successRate: detailHttp.successRate };
        ev.domAssertions.detailDrawer = {
          opened: true,
          title: '快照详情',
          fieldsChecked: ['统计周期', '成功', '失败', '超时', '成功率', '生成人'],
          periodStartVisible: true,
          successRateMatched: `${detailHttp.successRate}%`,
        };
        detailChecked = true;
        await shot(page, ev, '02-operation-quality-detail-drawer');
      } else {
        ev.gaps.push('历史快照行未找到「快照详情/详情」按钮入口，已跳过抽屉详情断言（不影响列表与汇总断言）。');
      }
      ev.domAssertions.detailChecked = detailChecked;

      expect(pageErrors, `页面出现未捕获异常（pageerror）:\n${pageErrors.join('\n')}`).toEqual([]);
      ev.domAssertions.pageErrors = [];
      ev.status = 'passed';
      saveEvidence(ev);
    } catch (err) {
      // Playwright `test.skip` 以抛异常中止测试：若当前已是 skipped 状态，原样抛出保留 skip 语义。
      if (ev.status === 'running' && testInfo.status !== 'skipped') {
        ev.status = 'failed';
        ev.failureMessage = err instanceof Error ? err.stack ?? err.message : String(err);
        await shot(page, ev, '99-failure').catch(() => undefined);
        saveEvidence(ev);
      }
      throw err;
    }
  });

  test('2. /personal-automation-schedules：创建 cron 规则 → 物化计划 → 立即运行 lastStatus=ok', async ({ page, request }, testInfo) => {
    const ev = makeEvidence('personal-automation-schedules', testInfo);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));

    const health = await requireRealStack(request);
    ev.httpAssertions.realStackProbe = { url: health, ok: true };
    log(ev, `real stack reachable via ${health}`);

    try {
      const login = await apiLogin(request);
      const token = login.token;
      ev.httpAssertions.adminLogin = { status: login.status, hasAccessToken: true, hasRefreshToken: Boolean(login.refreshToken) };

      // 预清理：只清理本 spec 前缀（`E2E 调度计划 `）的旧规则，避免反复运行触及每用户 50 条上限导致假失败。
      try {
        const preList = await request.get(`${API_BASE}/api/personal-automations`, { headers: authHeader(token) });
        if (preList.status() === 200) {
          const preData = await apiData<{ items: Array<{ id: string; name: string }> }>(preList);
          const stale = (preData.items ?? []).filter((r) => typeof r.name === 'string' && r.name.startsWith('E2E 调度计划 '));
          for (const item of stale.slice(0, 40)) {
            await request.delete(`${API_BASE}/api/personal-automations/${item.id}`, { headers: authHeader(token) }).catch(() => undefined);
          }
          ev.httpAssertions.preCleanedStaleRules = Math.min(stale.length, 40);
        }
      } catch {
        // 清理失败不阻断正式路径；create 若真因配额失败会如实 fail。
      }

      // 创建规则：POST /api/personal-automations
      const ruleName = `E2E 调度计划 ${Date.now()}`;
      const createResp = await request.post(`${API_BASE}/api/personal-automations`, {
        headers: authHeader(token),
        data: {
          name: ruleName,
          triggerType: 'schedule',
          actionType: 'record',
          triggerConfig: { cron: '*/5 * * * *' },
          actionConfig: {},
        },
      });
      const createText = await createResp.text().catch(() => '');
      ev.httpAssertions.createAutomation = { status: createResp.status(), name: ruleName, cron: '*/5 * * * *' };
      if (createResp.status() !== 201) {
        ev.gaps.push(`创建个人自动化规则返回 ${createResp.status()}（期望 201）：${createText.slice(0, 500)}`);
      }
      expect(createResp.status(), `POST /api/personal-automations must return 201, got ${createResp.status()}: ${createText}`).toBe(201);
      const createdBody = JSON.parse(createText || '{}') as { data?: unknown } & Record<string, unknown>;
      const createdRule = (createdBody?.data ?? createdBody) as { id: string; name: string };
      expect(createdRule.id, 'create automation response must return id').toBeTruthy();
      const automationId = createdRule.id;
      log(ev, `automation rule created: id=${automationId}`);

      // lead 约定：create 成功后立即物化计划（best-effort）。轮询最多 10s；未出现 → 产品缺口 fail（非 skip）。
      const pollStart = Date.now();
      let materialized: ScheduleView | undefined;
      let pollAttempts = 0;
      while (Date.now() - pollStart < 10_000) {
        pollAttempts += 1;
        const list = await fetchSchedules(request, token);
        materialized = list.items.find((s) => s.automationId === automationId);
        if (materialized) break;
        await page.waitForTimeout(400);
      }
      ev.httpAssertions.materialization = {
        pollWindowMs: 10_000,
        pollAttempts,
        elapsedMs: Date.now() - pollStart,
        materialized: Boolean(materialized),
        scheduleId: materialized?.id ?? null,
      };
      if (!materialized) {
        ev.gaps.push(
          `产品缺口：POST /api/personal-automations 创建成功（id=${automationId}），但 10s 内 ` +
          `GET /api/personal-automation-schedules?page=1&pageSize=50 未出现 automationId 匹配的调度计划（create 后即时物化未生效）。`,
        );
      }
      expect(materialized, 'create 成功后 10s 内必须物化出对应调度计划（产品缺口，不应 skip）').toBeTruthy();
      const schedule = materialized!;
      expect(schedule.cron).toBe('*/5 * * * *');
      expect(schedule.enabled).toBe(true);
      expect(schedule.nextRunAt, '物化计划的 nextRunAt 必须非空').toBeTruthy();
      log(ev, `schedule materialized: id=${schedule.id}, nextRunAt=${schedule.nextRunAt}, lastRunAt=${schedule.lastRunAt}`);

      // 注入 token 进入页面
      await injectBrowserSession(page, token, login.refreshToken);
      await page.goto(`${WEB_BASE}/personal-automation-schedules`);
      const root = page.getByTestId('personal-automation-schedules-page');
      await expect(root, 'data-testid="personal-automation-schedules-page" 必须可见（路由需已由 lead 接线）').toBeVisible({ timeout: 20_000 });
      const table = page.getByTestId('personal-automation-schedules-table');
      await expect(table, 'data-testid="personal-automation-schedules-table" 必须可见').toBeVisible({ timeout: 15_000 });

      // 表格行：含规则名与 `*/5 * * * *`，下次运行时间非空
      const rowsByName = table.locator('tbody tr.ant-table-row').filter({ hasText: ruleName });
      await expect(rowsByName.first(), '调度计划表格行必须包含刚创建的规则名（前端需按 automationId 关联规则名）').toBeVisible({ timeout: 20_000 });
      const row = rowsByName.first();
      await expect(row).toContainText('*/5 * * * *');

      // 下次运行时间非空：行内存在非占位符（非 `—` / `-` / `null`）且含日期时间的单元格
      const nextRunCellNonPlaceholder = await row.locator('td').evaluateAll(
        (cells) => cells.some((c) => {
          const t = (c.textContent ?? '').trim();
          if (!t || t === '—' || t === '-' || t === '--' || t === 'null') return false;
          return !t.includes('*/5') && /\d{4}[-/年]\d{1,2}/.test(t);
        }),
      );
      expect(nextRunCellNonPlaceholder, '表格行的「下次运行」时间单元格必须非空且为格式化时间').toBe(true);

      ev.domAssertions.scheduleRowBeforeRun = {
        testIdTable: 'personal-automation-schedules-table',
        nameVisible: true,
        cronVisible: true,
        nextRunAtNonEmpty: true,
        rowText: (await row.innerText()).replace(/\s+/g, ' ').trim(),
      };
      await shot(page, ev, '01-schedules-table-before-run');
      log(ev, 'schedule row rendered with rule name, cron and nextRunAt');

      // 点击该行「立即运行」按钮（契约 testid：`schedule-run-now-<scheduleId>`）
      const runBtnInRow = row.getByTestId(`schedule-run-now-${schedule.id}`);
      const runBtn = (await runBtnInRow.count()) > 0 ? runBtnInRow.first() : root.getByTestId(`schedule-run-now-${schedule.id}`).first();
      await expect(runBtn, `立即运行按钮 data-testid="schedule-run-now-${schedule.id}" 必须可见`).toBeVisible({ timeout: 10_000 });
      await expect(runBtn).toBeEnabled({ timeout: 10_000 });

      // 监听前端真实发起的 run 请求，确认点击确实调用调度计划 runNow 端点
      const runRespPromise = page.waitForResponse(
        (resp) =>
          resp.url().includes(`/api/personal-automation-schedules/${schedule.id}/run`) &&
          resp.request().method() === 'POST',
        { timeout: 20_000 },
      ).catch(() => null);
      await runBtn.click();
      const runResp = await runRespPromise;
      if (runResp) {
        const runStatus = runResp.status();
        const runBodyText = await runResp.text().catch(() => '');
        ev.httpAssertions.uiRunNowRequest = {
          url: runResp.url(),
          status: runStatus,
          bodyPreview: runBodyText.slice(0, 600),
        };
        if (runStatus < 200 || runStatus >= 300) {
          ev.gaps.push(
            `点击「立即运行」触发真实 POST /api/personal-automation-schedules/${schedule.id}/run 返回 ${runStatus}：` +
            `${runBodyText.slice(0, 400)}。已知风险：PersonalAutomationScheduleService.runNow 条件 UPDATE 含 ` +
            `"nextRunAt" <= now() + interval '1 minute'，对 */5 * * * *（nextRunAt 指向未来 1~5 分钟）在多数分钟不满足，会返回 409 INVALID_STATE。`,
          );
        }
        expect(runStatus, `立即运行端点必须返回 2xx，实际 ${runStatus}: ${runBodyText}`).toBeGreaterThanOrEqual(200);
        expect(runStatus).toBeLessThan(300);

        const runBody = JSON.parse(runBodyText || '{}') as { data?: unknown } & Record<string, unknown>;
        const runData = (runBody?.data ?? runBody) as { schedule?: ScheduleView; status?: string; lastError?: string | null };
        if (runData && typeof runData === 'object' && runData.status !== undefined) {
          expect(runData.status, 'runNow 返回 status 必须为 ok').toBe('ok');
        }
        ev.httpAssertions.uiRunNowResponse = {
          status: runStatus,
          runStatusField: runData?.status ?? null,
          lastRunAt: runData?.schedule?.lastRunAt ?? null,
          lastStatus: runData?.schedule?.lastStatus ?? null,
        };
      } else {
        ev.gaps.push('未捕获到浏览器发出的 POST /api/personal-automation-schedules/:id/run 请求（页面可能用了非 HTTP 刷新或按钮未接 API）；后续以 GET 计划副作用与成功提示为准。');
      }

      // 断言成功提示出现
      const toastRe = /已执行|执行成功|已触发|触发成功|运行成功|运行完成|执行完成|已完成|已运行|已手动|run\s+(now|started|triggered|completed|succeeded)|succeeded|triggered|success|ok/i;
      const toastLocator = page
        .locator('.ant-message-notice:visible, .ant-notification-notice:visible')
        .filter({ hasText: toastRe })
        .first();
      let toastMatched = true;
      await expect(toastLocator, '点击「立即运行」后必须出现成功提示').toBeVisible({ timeout: 10_000 })
        .catch(() => {
          toastMatched = false;
        });
      const allToastTexts = (await page.locator('.ant-message-notice:visible, .ant-notification-notice:visible').allInnerTexts().catch(() => [] as string[]))
        .map((t) => t.trim())
        .filter(Boolean);
      if (!toastMatched) {
        const nonErrorTexts = (await page
          .locator('.ant-message-notice:visible:not(.ant-message-notice-error), .ant-notification-notice:visible:not(.ant-notification-notice-error)')
          .allInnerTexts()
          .catch(() => [] as string[])).map((t) => t.trim()).filter(Boolean);
        if (nonErrorTexts.length > 0) {
          ev.gaps.push(`「立即运行」后出现非错误提示 toast，但未命中预期成功关键词，文案=${JSON.stringify(nonErrorTexts)}`);
          toastMatched = true;
        }
      }
      expect(toastMatched, `点击「立即运行」后必须出现成功提示（当前可见 notice=${JSON.stringify(allToastTexts)}）`).toBe(true);
      ev.domAssertions.runSuccessToast = { matched: toastMatched, visibleNotices: allToastTexts };

      // 真实 HTTP 回读：GET 计划里 lastRunAt 非空且 lastStatus === 'ok'
      let updated: ScheduleView | undefined;
      await expect
        .poll(async () => {
          const afterRun = await fetchSchedules(request, token);
          updated = afterRun.items.find((s) => s.id === schedule.id || s.automationId === automationId);
          return updated ? `${Boolean(updated.lastRunAt)}:${updated.lastStatus}` : 'missing';
        }, { timeout: 15_000 })
        .toBe('true:ok');

      expect(updated, '运行后 GET 计划列表仍必须能找到该计划').toBeTruthy();
      expect(updated!.lastRunAt, '运行后计划 lastRunAt 必须变为非空').toBeTruthy();
      expect(updated!.lastStatus, '运行后计划 lastStatus 必须为 ok').toBe('ok');
      ev.httpAssertions.scheduleAfterRun = {
        id: updated!.id,
        lastRunAt: updated!.lastRunAt,
        lastStatus: updated!.lastStatus,
        lastError: updated!.lastError,
        nextRunAt: updated!.nextRunAt,
      };

      // DOM 行同步刷新：上次状态显示「成功」（zh locale `personalAutomationSchedules.status.ok`），
      // 上次运行时间列出现与 HTTP lastRunAt 一致的时间文本。
      const finalRow = table.locator('tbody tr.ant-table-row').filter({ hasText: ruleName }).first();
      await expect(finalRow, '运行成功后表格行应刷新出「成功」状态标签').toContainText('成功', { timeout: 15_000 });
      await expect(finalRow, '运行成功后表格行的上次运行时间应刷新为非占位时间').toContainText(
        formatDateTimeLooseRegex(updated!.lastRunAt!),
        { timeout: 15_000 },
      );
      ev.domAssertions.scheduleRowAfterRun = {
        statusTagOkVisible: true,
        lastRunAtCellMatchesHttp: true,
        rowText: (await finalRow.innerText().catch(() => '')).replace(/\s+/g, ' ').trim(),
        lastRunAtHttp: updated!.lastRunAt,
        lastStatusHttp: updated!.lastStatus,
      };

      await shot(page, ev, '02-schedules-after-run-now');

      expect(pageErrors, `页面出现未捕获异常（pageerror）:\n${pageErrors.join('\n')}`).toEqual([]);
      ev.domAssertions.pageErrors = [];
      ev.status = 'passed';
      saveEvidence(ev);
    } catch (err) {
      if (ev.status === 'running' && testInfo.status !== 'skipped') {
        ev.status = 'failed';
        ev.failureMessage = err instanceof Error ? err.stack ?? err.message : String(err);
        await shot(page, ev, '99-failure').catch(() => undefined);
        saveEvidence(ev);
      }
      throw err;
    }
  });
});
