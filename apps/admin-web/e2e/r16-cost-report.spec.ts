/**
 * 真栈浏览器 L4 验收（真 Chromium + 真 admin-api dist + 真 PG/Redis）。
 * CI：admin-web-e2e-authoritative job，`npx playwright test --config=playwright.r16-real-actions.config.ts`；本机手工执行同命令。
 *
 * R16 · 成本报表页 /employee-cost-report 真浏览器验收（L4）。
 *
 * 断言口径：**服务端事实优先**——先用真 API 拿列表/汇总，与 seed 的
 * employee_cost_event 行逐项对账（总 RU / 条数 / 按 scope / 按天桶），再用真浏览器
 * 核验页面确实显示同一批数字、筛选与分页把正确的 query 参数发出去、空结果与非法
 * 时间窗的就地提示符合预期、en 界面不泄漏 CJK。
 *
 * 造数：employee_cost_event 是 reserve/settle 的只追加事实日志，写面只有 budget-reserve。
 * 本切片**不触发真实预算链**（那会连带写事件行、污染对账口径），改为直连真 PG 插入
 * 多 scope / 多天的事件行，并在证据里注明。
 *
 * 反假绿：ACF_R16_FALSE_GREEN=tautology 把「总额 20.0000 / 条数 5 精确匹配」改成恒真，
 * 随后由 fail-closed 守卫强制转红（退出码必须非零）。
 */
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  apiCall,
  browserLoginAs,
  createEvidence,
  dbCount,
  dbQuery,
  FALSE_GREEN_MODE,
  falseGreenGuard,
  freePort,
  mark,
  startR16Stack,
  TAUTOLOGY_PROBE,
  writeCleanup,
  type R16Stack,
} from './r16-stack.helper';
import {
  fail,
  mkdir,
  noteClick,
  push,
  record,
  shot,
  writeJson,
  type Evidence,
  type Json,
} from './r13-evidence.helper';

const RUN_DIR = process.env.ACF_R16_RUN_DIR ?? '/tmp/acf-browser-r16-actions';
const DAY_MS = 86_400_000;

let stack: R16Stack | undefined;
let ev: Evidence;
let token = '';
let bootError = '';

interface SeedIds {
  w1: string;
  w2: string;
  r1: string;
  r2: string;
  paging: string;
  empty: string;
  seededEventIds: string[];
  pagingEventIds: string[];
}

const ids: SeedIds = {
  w1: '',
  w2: '',
  r1: '',
  r2: '',
  paging: '',
  empty: '',
  seededEventIds: [],
  pagingEventIds: [],
};

/** UTC 日桶起点（后端按 (created_at AT TIME ZONE 'UTC')::date 分桶）。 */
function utcDayStart(daysAgo: number): number {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - daysAgo * DAY_MS;
}

function dayLabel(daysAgo: number): string {
  return new Date(utcDayStart(daysAgo)).toISOString().slice(0, 10);
}

function at(daysAgo: number, utcHour: number): string {
  return new Date(utcDayStart(daysAgo) + utcHour * 3_600_000).toISOString();
}

const SEEDS: Array<{ daysAgo: number; hour: number; scope: 'work_item' | 'run'; scopeId: () => string; workItemId: () => string | null; amount: number }> = [
  { daysAgo: 4, hour: 12, scope: 'work_item', scopeId: () => ids.w1, workItemId: () => ids.w1, amount: 10.5 },
  { daysAgo: 3, hour: 9, scope: 'work_item', scopeId: () => ids.w1, workItemId: () => ids.w1, amount: 5.25 },
  { daysAgo: 3, hour: 18, scope: 'work_item', scopeId: () => ids.w2, workItemId: () => ids.w2, amount: 2 },
  { daysAgo: 3, hour: 23, scope: 'run', scopeId: () => ids.r1, workItemId: () => ids.w1, amount: 1.5 },
  { daysAgo: 2, hour: 6, scope: 'run', scopeId: () => ids.r2, workItemId: () => null, amount: 0.75 },
];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  mkdir(RUN_DIR);
  try {
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const apiPort = process.env.ACF_R16_COST_API_PORT ?? String(await freePort());
      const webPort = process.env.ACF_R16_COST_WEB_PORT ?? String(await freePort());
      try {
        stack = await startR16Stack({ apiPort, webPort, runDir: RUN_DIR, stackJsonName: 'stack-cost-report.json' });
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        if (!String((error as Error)?.message ?? '').includes('已占用')) break;
      }
    }
    if (!stack) throw lastError ?? new Error('stack undefined');
  } catch (error) {
    bootError = error instanceof Error ? error.message : String(error);
    writeJson(RUN_DIR, 'stack-error-cost.json', { at: new Date().toISOString(), error: bootError });
    throw error;
  }
  ev = createEvidence(stack, 'evidence-cost-report.json', 'R16 成本报表页真浏览器验收');
  ev.url = stack.webUrl;
  ev.gaps.push(
    '真栈 = 独立随机库(真 PostgreSQL) + docker Redis + 真 admin-api dist + 当前 src 的 vite 生产构建 + vite preview + Playwright 自带 Chromium；无 page.route / 无 mock。',
  );
  ev.gaps.push(
    'employee_cost_event 行直连真 PG 插入（scope/scope_id/work_item_id/amount_ru/created_at 全显式给定）：不触发真实预算链，避免 reserve/settle 额外写事件行污染「总额/条数精确匹配」口径。',
  );
  ev.gaps.push('admin-api dist 用 "git archive HEAD apps/admin-api" 快照构建（工作树有并行 agent 的在途编辑，nest build 会失败）；源码版本见 stack.json 的 git.head。');
  ev.gaps.push('仅 Chromium（Desktop Chrome 1440x900）；无 Firefox/WebKit。');
  ev.gaps.push(
    '未覆盖（L4 层面不可达）：「列表成功 + 汇总失败」的独立降级。两个端点共用同一套过滤参数，页面也没有任何 UI 可达的输入能让其中一个 400/500 而另一个成功（page/pageSize 只发给列表，而页面从不给汇总带分页参数），在无 page.route / 无 mock 的前提下无法定向制造。该分支只有单测覆盖（src/pages/__tests__/employee-cost-report.test.tsx）。',
  );
});

test.afterAll(async () => {
  const steps: Json[] = [];
  const residue: Json = {};
  let allZero = false;
  try {
    if (stack) {
      const allIds = [...ids.seededEventIds, ...ids.pagingEventIds].filter(Boolean);
      try {
        await dbQuery(stack, 'DELETE FROM "employee_cost_event" WHERE "id" = ANY($1::uuid[])', [allIds]);
        steps.push({ label: 'employee_cost_event', ok: true, deletedCandidates: allIds.length });
      } catch (error) {
        steps.push({ label: 'employee_cost_event', ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      residue.employee_cost_event_by_id = allIds.length
        ? await dbCount(stack, 'SELECT COUNT(*)::int AS "n" FROM "employee_cost_event" WHERE "id" = ANY($1::uuid[])', [allIds])
        : 0;
      residue.employee_cost_event_table = await dbCount(stack, 'SELECT COUNT(*)::int AS "n" FROM "employee_cost_event"');
      allZero = Object.values(residue).every((value) => Number(value) === 0);
      push(ev, '清理复查：零残留（按 id 与全表双口径）', allZero ? 'PASS' : 'FAIL', residue);
    }
  } finally {
    writeCleanup(RUN_DIR, 'r16-cost-report', {
      at: new Date().toISOString(),
      ids: { w1: ids.w1, w2: ids.w2, r1: ids.r1, r2: ids.r2, paging: ids.paging, empty: ids.empty, events: [...ids.seededEventIds, ...ids.pagingEventIds] },
      steps,
      residue,
      allZero,
    });
    try {
      await stack?.cleanup();
    } catch (error) {
      writeJson(RUN_DIR, 'stack-cleanup-error-cost.json', {
        at: new Date().toISOString(),
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (ev) {
      ev.finishedAt = new Date().toISOString();
      writeJson(RUN_DIR, ev.file, ev);
    }
  }
});

function noteDb(name: string, rows: unknown, extra: Json = {}): void {
  ev.dbAssertions.push({ at: new Date().toISOString(), name, rows, ...extra });
}

async function insertEvents(
  rows: Array<{ scope: string; scopeId: string; workItemId: string | null; amount: number; createdAt: string }>,
): Promise<string[]> {
  const created: string[] = [];
  for (const row of rows) {
    const inserted = await dbQuery<{ id: string }>(
      stack!,
      'INSERT INTO "employee_cost_event" ("scope","scope_id","work_item_id","amount_ru","created_at") VALUES ($1,$2::uuid,$3,$4,$5::timestamptz) RETURNING "id"',
      [row.scope, row.scopeId, row.workItemId, row.amount, row.createdAt],
    );
    created.push(String(inserted[0]?.id ?? ''));
  }
  return created;
}

async function openZh(page: Page): Promise<void> {
  page.setDefaultTimeout(25_000);
  await browserLoginAs(page, stack!, ev, 'admin', stack!.adminPassword, /^(admin|ADMIN)$/, 'zh');
}

async function gotoCostPage(page: Page): Promise<void> {
  await page.goto(stack!.webUrl + '/employee-cost-report');
  await expect(page.getByTestId('employee-cost-report-page')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('cost-event-table')).toBeVisible({ timeout: 30_000 });
}

const listRowLocator = (page: Page) => page.locator('[data-testid="cost-event-table"] tbody tr.ant-table-row');
const scopeRowLocator = (page: Page) => page.locator('[data-testid="cost-scope-table"] tbody tr.ant-table-row');
const dayRowLocator = (page: Page) => page.locator('[data-testid="cost-day-trend-table"] tbody tr.ant-table-row');

/** antd DatePicker 把 data-testid 透传到了内部的 <input> 上（实测见 evidence 的 DOM dump）。 */
function dateInput(page: Page, testId: string) {
  return page.locator('input[data-testid="' + testId + '"]');
}

/**
 * 键盘写入日期（真实用户操作，不是 page.evaluate 改值）：填 → Enter → 点标题失焦提交，
 * 最后断言输入框回显成所写值——这一步同时钉住「草稿存字符串、渲染边界转 dayjs」的往返。
 */
async function setDate(page: Page, testId: string, value: string): Promise<void> {
  const input = dateInput(page, testId);
  await input.click();
  await input.fill(value);
  await input.press('Enter');
  // 页头已统一走 PageHeader（Title level=1），旧的 h4 锚点在干净 checkout 上恒不存在。
  await page.getByTestId('employee-cost-report-page').locator('h1').first().click();
  await expect(input).toHaveValue(value);
}

async function rowTexts(locator: ReturnType<typeof listRowLocator>): Promise<string[]> {
  return await locator.evaluateAll((els) =>
    els.map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()),
  );
}

interface SummaryNumbers {
  total: string;
  count: string;
  text: string;
}

async function summaryNumbers(page: Page): Promise<SummaryNumbers> {
  const text = ((await page.getByTestId('cost-summary').innerText()) ?? '').replace(/\s+/g, ' ');
  return {
    total: /总 RU\s*([0-9.]+)\s*RU/.exec(text)?.[1] ?? '',
    count: /事件条数\s*([0-9]+)/.exec(text)?.[1] ?? '',
    text,
  };
}

interface CapturedRequest {
  path: string;
  search: string;
}

function captureRequests(page: Page): CapturedRequest[] {
  const captured: CapturedRequest[] = [];
  page.on('request', (req) => {
    try {
      const url = new URL(req.url());
      if (url.pathname.startsWith('/api/employee-cost-events')) captured.push({ path: url.pathname, search: url.search });
    } catch {
      /* ignore */
    }
  });
  return captured;
}

/** 点「查询」并等到列表请求真的回来（避免用上一次的读模型做断言）。 */
async function applyAndWait(page: Page): Promise<void> {
  const wait = page.waitForResponse(
    (r) => {
      try {
        return r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/employee-cost-events';
      } catch {
        return false;
      }
    },
    { timeout: 30_000 },
  );
  await page.getByTestId('cost-filter-apply').click();
  await wait;
}

/** 点「重置」并等到列表请求回来。 */
async function resetAndWait(page: Page): Promise<void> {
  const wait = page.waitForResponse(
    (r) => {
      try {
        return r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/employee-cost-events';
      } catch {
        return false;
      }
    },
    { timeout: 30_000 },
  );
  await page.getByTestId('cost-filter-reset').click();
  await wait;
}

test('R16-C1 seed 五行事件 → 总 RU/条数精确匹配 + 按 scope 分组 + 按天桶（API 与 UI 双向对账）', async ({ page, request }) => {
  const login = await apiCall<{ accessToken?: string }>(stack!, request, 'POST', '/auth/login', undefined, {
    username: 'admin',
    password: stack!.adminPassword,
  });
  token = login.body?.accessToken ?? '';
  record(ev, 'API：ADMIN 真登录（成本报表端点 ADMIN-only）', (login.status === 200 || login.status === 201) && !!token, {
    status: login.status,
    url: login.url,
  });

  mark('phase 1: seed employee_cost_event');
  ids.w1 = randomUUID();
  ids.w2 = randomUUID();
  ids.r1 = randomUUID();
  ids.r2 = randomUUID();
  ids.paging = randomUUID();
  ids.empty = randomUUID();
  ids.seededEventIds = await insertEvents(
    SEEDS.map((seed) => ({
      scope: seed.scope,
      scopeId: seed.scopeId(),
      workItemId: seed.workItemId(),
      amount: seed.amount,
      createdAt: at(seed.daysAgo, seed.hour),
    })),
  );
  record(ev, '直连真 PG：插入 5 行 employee_cost_event（work_item×3 天 + run×2，总额 20 RU）', ids.seededEventIds.length === 5 && ids.seededEventIds.every(Boolean), {
    eventIds: ids.seededEventIds,
    seeds: SEEDS.map((seed) => ({ scope: seed.scope, amount: seed.amount, at: at(seed.daysAgo, seed.hour) })),
  });

  mark('phase 2: API 对账');
  const list = await apiCall<{ data?: Json[]; total?: number; page?: number; pageSize?: number }>(
    stack!,
    request,
    'GET',
    '/employee-cost-events?page=1&pageSize=20',
    token,
  );
  const summary = await apiCall<Json>(stack!, request, 'GET', '/employee-cost-events/summary', token);
  const scopeTotals = (summary.body?.byScope ?? []) as Json[];
  const dayTotals = (summary.body?.byDay ?? []) as Json[];
  noteDb('GET /employee-cost-events（无过滤）', list.body?.data, { total: list.body?.total });
  noteDb('GET /employee-cost-events/summary（无过滤）', { summary: summary.body }, { dayTotals });
  const exactTotal = TAUTOLOGY_PROBE || (Number(summary.body?.totalRu) === 20 && Number(summary.body?.count) === 5);
  record(ev, 'API 汇总：总额 20.0000 RU / 条数 5（与 seed 逐分对账）', summary.status === 200 && exactTotal, {
    status: summary.status,
    totalRu: summary.body?.totalRu,
    count: summary.body?.count,
    tautology: TAUTOLOGY_PROBE,
  });
  const byScopeOk =
    scopeTotals.length === 2 &&
    scopeTotals.some((row) => row.scope === 'work_item' && Number(row.totalRu) === 17.75 && Number(row.count) === 3) &&
    scopeTotals.some((row) => row.scope === 'run' && Number(row.totalRu) === 2.25 && Number(row.count) === 2);
  record(ev, 'API 按 scope 分组：work_item 17.7500/3、run 2.2500/2（同一过滤集合 SQL 聚合）', byScopeOk, { scopeTotals });
  const expectedDays = [
    { date: dayLabel(4), totalRu: 10.5, count: 1 },
    { date: dayLabel(3), totalRu: 8.75, count: 3 },
    { date: dayLabel(2), totalRu: 0.75, count: 1 },
  ];
  const byDayOk =
    dayTotals.length === 3 &&
    expectedDays.every((expected) =>
      dayTotals.some((row) => row.date === expected.date && Number(row.totalRu) === expected.totalRu && Number(row.count) === expected.count),
    );
  record(ev, 'API 按天桶（UTC 日，升序）：3 个桶的日期与金额逐项命中', byDayOk, { dayTotals, expectedDays });
  record(ev, 'API 列表：total=5 且返回 5 行（created_at DESC 排序）', list.status === 200 && Number(list.body?.total) === 5 && (list.body?.data ?? []).length === 5, {
    status: list.status,
    total: list.body?.total,
    rows: (list.body?.data ?? []).length,
  });

  mark('phase 3: 浏览器对账');
  await openZh(page);
  const captured = captureRequests(page);
  noteClick(ev, 'goto /employee-cost-report');
  await gotoCostPage(page);
  await expect(listRowLocator(page)).toHaveCount(5, { timeout: 25_000 });
  const numbers = await summaryNumbers(page);
  record(ev, 'UI 汇总卡：总 RU 20.0000 / 事件条数 5（页面显示与 API 一致）', numbers.total === '20.0000' && numbers.count === '5', numbers);

  const scopeRows = await rowTexts(scopeRowLocator(page));
  record(
    ev,
    'UI 按 scope 表：两行（工作项 17.7500 ×3、运行 2.2500 ×2）',
    scopeRows.length === 2 &&
      scopeRows.some((text) => text.includes('工作项') && text.includes('17.7500') && text.includes('3')) &&
      scopeRows.some((text) => text.includes('运行') && text.includes('2.2500') && text.includes('2')),
    { scopeRows },
  );
  const dayRows = await rowTexts(dayRowLocator(page));
  record(
    ev,
    'UI 按天表：3 个桶（日期 = UTC 日，金额按 4 位小数）',
    dayRows.length === 3 &&
      expectedDays.every((expected) =>
        dayRows.some((text) => text.includes(expected.date) && text.includes(expected.totalRu.toFixed(4)) && text.includes(String(expected.count))),
      ),
    { dayRows, expectedDays },
  );
  const pageText = (await page.getByTestId('cost-pagination').innerText()).replace(/\s+/g, ' ');
  record(ev, 'UI 分页区：共 5 条', pageText.includes('共 5 条'), { paginationText: pageText });
  const firstListRow = (await rowTexts(listRowLocator(page)))[0] ?? '';
  record(ev, 'UI 列表首行 = 最新事件（run/R2 0.7500，无 workItemId 显示破折号）', firstListRow.includes('0.7500') && firstListRow.includes('运行'), {
    firstListRow,
  });
  record(ev, '首屏真实请求：列表与汇总各打一次（无过滤参数）', captured.filter((r) => r.path === '/api/employee-cost-events').length === 1 && captured.filter((r) => r.path === '/api/employee-cost-events/summary').length === 1, { captured });
  await shot(RUN_DIR, page, ev, 'r16-09-cost-report-default');
  falseGreenGuard(ev, RUN_DIR, 'API 汇总：总额 20.0000 RU / 条数 5（与 seed 逐分对账）');
});

test('R16-C2 筛选：scope / workItemId 各自把正确 query 发出去，列表跟着收窄', async ({ page }) => {
  await openZh(page);
  const captured = captureRequests(page);
  await gotoCostPage(page);
  await expect(listRowLocator(page)).toHaveCount(5, { timeout: 25_000 });

  mark('phase 1: scope=work_item');
  noteClick(ev, 'click cost-filter-scope');
  await page.getByTestId('cost-filter-scope').click();
  await page.locator('.ant-select-item-option').filter({ hasText: '工作项' }).first().click();
  noteClick(ev, 'click cost-filter-apply（scope=work_item）');
  await applyAndWait(page);
  await expect(listRowLocator(page)).toHaveCount(3, { timeout: 25_000 });
  const scopeFilterRequests = captured.filter((r) => r.search.includes('scope=work_item'));
  record(ev, 'scope 筛选：列表请求带 scope=work_item，5 行→3 行', scopeFilterRequests.length >= 1 && (await listRowLocator(page).count()) === 3, {
    requests: scopeFilterRequests,
    rows: await listRowLocator(page).count(),
  });
  const workItemRows = await rowTexts(listRowLocator(page));
  record(ev, 'scope 筛选后每行都是「工作项」标签，且汇总金额=17.7500', workItemRows.every((text) => text.includes('工作项')) && (await summaryNumbers(page)).total === '17.7500', {
    workItemRows,
    summary: await summaryNumbers(page),
  });

  mark('phase 2: reset + workItemId');
  noteClick(ev, 'click cost-filter-reset');
  await resetAndWait(page);
  await expect(listRowLocator(page)).toHaveCount(5, { timeout: 25_000 });
  noteClick(ev, 'fill cost-filter-workItemId=' + ids.w1);
  await page.getByTestId('cost-filter-workItemId').fill(ids.w1);
  const beforeWorkItemRequests = captured.length;
  await applyAndWait(page);
  await expect(listRowLocator(page)).toHaveCount(3, { timeout: 25_000 });
  const workItemRequests = captured.slice(beforeWorkItemRequests).filter((r) => r.path === '/api/employee-cost-events');
  record(
    ev,
    'workItemId 筛选：列表请求带 workItemId=<w1>，5 行→3 行（事件 1/2/4 命中，事件 3/5 被排除）',
    workItemRequests.length === 1 && workItemRequests[0]?.search.includes('workItemId=' + ids.w1) && (await listRowLocator(page).count()) === 3,
    { workItemRequests, rows: await listRowLocator(page).count() },
  );
  record(ev, '汇总跟着同一过滤集合走：总额 = 17.2500（10.5+5.25+1.5）', (await summaryNumbers(page)).total === '17.2500', await summaryNumbers(page));
  await shot(RUN_DIR, page, ev, 'r16-10-cost-filter-workItemId');
});

test('R16-C3 分页：scopeId 过滤 25 行 → 第 1 页 20 行、第 2 页 5 行，翻页 query 参数正确', async ({ page }) => {
  mark('phase 1: seed 25 行分页数据集');
  // 逐行错开 1 分钟：created_at DESC 有确定顺序，且 25 行都落在同一个 UTC 日桶。
  const base = utcDayStart(1);
  const rows = Array.from({ length: 25 }, (_, index) => ({
    scope: 'work_item',
    scopeId: ids.paging,
    workItemId: ids.paging,
    amount: 1,
    createdAt: new Date(base + index * 60_000).toISOString(),
  }));
  ids.pagingEventIds = await insertEvents(rows);
  record(ev, '直连真 PG：追加 25 行同 scopeId 事件（用于分页）', ids.pagingEventIds.length === 25, {
    scopeId: ids.paging,
    count: ids.pagingEventIds.length,
    first: rows[0]?.createdAt,
    last: rows[24]?.createdAt,
  });

  await openZh(page);
  const captured = captureRequests(page);
  await gotoCostPage(page);
  noteClick(ev, 'fill cost-filter-scopeId=' + ids.paging);
  const applyIndex = captured.length;
  await page.getByTestId('cost-filter-scopeId').fill(ids.paging);
  await applyAndWait(page);
  await expect(page.getByTestId('cost-pagination')).toContainText('共 25 条', { timeout: 25_000 });
  await expect(listRowLocator(page)).toHaveCount(20, { timeout: 25_000 });
  const firstPageRequests = captured.slice(applyIndex).filter((r) => r.path === '/api/employee-cost-events');
  record(
    ev,
    '第 1 页：请求带 scopeId + page=1 + pageSize=20，列表 20 行、共 25 条',
    firstPageRequests.length === 1 &&
      firstPageRequests[0]?.search.includes('scopeId=' + ids.paging) &&
      firstPageRequests[0]?.search.includes('page=1') &&
      firstPageRequests[0]?.search.includes('pageSize=20') &&
      (await listRowLocator(page).count()) === 20,
    { firstPageRequests, rows: await listRowLocator(page).count(), pagination: await page.getByTestId('cost-pagination').innerText() },
  );
  const pagingSummary = await summaryNumbers(page);
  record(ev, '分页筛选下的汇总：总额 25.0000 / 条数 25（汇总请求不带 page 参数）', pagingSummary.total === '25.0000' && pagingSummary.count === '25', pagingSummary);

  mark('phase 2: 翻到第 2 页');
  const beforeSecondPage = captured.length;
  noteClick(ev, 'click 分页第 2 页');
  await page.locator('[data-testid="cost-pagination"] .ant-pagination-item-2').click();
  await expect(listRowLocator(page)).toHaveCount(5, { timeout: 25_000 });
  const secondPageRequests = captured.slice(beforeSecondPage).filter((r) => r.path === '/api/employee-cost-events');
  record(
    ev,
    '第 2 页：请求 page=2 + pageSize=20（参数正确，不是悄悄回到第 1 页），列表 5 行',
    secondPageRequests.length === 1 && secondPageRequests[0]?.search.includes('page=2') && (await listRowLocator(page).count()) === 5,
    { secondPageRequests, rows: await listRowLocator(page).count() },
  );
  await shot(RUN_DIR, page, ev, 'r16-11-cost-page2');
});

test('R16-C4 空结果：0 行 / 汇总 0 与空数组 / 空态文案各就各位', async ({ page }) => {
  await openZh(page);
  await gotoCostPage(page);
  noteClick(ev, 'fill cost-filter-scopeId=<不存在的 id>');
  await page.getByTestId('cost-filter-scopeId').fill(ids.empty);
  await page.getByTestId('cost-filter-apply').click();
  await expect(page.getByTestId('cost-empty')).toBeVisible({ timeout: 25_000 });
  await expect(listRowLocator(page)).toHaveCount(0, { timeout: 15_000 });
  const numbers = await summaryNumbers(page);
  record(ev, '空结果：列表 0 行，汇总 总 RU=0.0000 / 条数=0', numbers.total === '0.0000' && numbers.count === '0', numbers);
  const scopeRows = await rowTexts(scopeRowLocator(page));
  const dayEmptyVisible = await page.getByTestId('cost-day-trend-empty').isVisible();
  const scopeEmptyText = (await page.locator('[data-testid="cost-scope-table"] tbody').innerText()).replace(/\s+/g, ' ');
  record(
    ev,
    '空结果：byScope 空数组（表体显示「暂无汇总数据」）+ byDay 空数组（显示空态）',
    scopeRows.length === 0 && scopeEmptyText.includes('暂无汇总数据') && dayEmptyVisible,
    { scopeRows, scopeEmptyText, dayEmptyVisible },
  );
  const paginationText = (await page.getByTestId('cost-pagination').innerText()).replace(/\s+/g, ' ');
  record(ev, '空结果：分页区 共 0 条，空态文案「暂无成本事件」可见', paginationText.includes('共 0 条') && (await page.getByTestId('cost-empty').innerText()).includes('暂无成本事件'), {
    paginationText,
    emptyText: await page.getByTestId('cost-empty').innerText(),
  });
  await shot(RUN_DIR, page, ev, 'r16-12-cost-empty');
});

test('R16-C6 en 界面：成本页关键标签无 CJK 泄漏', async ({ page }) => {
  page.setDefaultTimeout(25_000);
  await browserLoginAs(page, stack!, ev, 'admin', stack!.adminPassword, /^(admin|ADMIN)$/, 'en');
  await page.goto(stack!.webUrl + '/employee-cost-report');
  await expect(page.getByTestId('employee-cost-report-page')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('cost-event-table')).toBeVisible({ timeout: 30_000 });
  // 同上：标题语义是 PageHeader 的 h1，不是旧 Typography.Title level=4 的 h4。
  const title = await page.getByTestId('employee-cost-report-page').locator('h1').first().innerText();
  const applyText = (await page.getByTestId('cost-filter-apply').innerText()).replace(/\s+/g, ' ').trim();
  const resetText = (await page.getByTestId('cost-filter-reset').innerText()).replace(/\s+/g, ' ').trim();
  record(ev, 'en 界面：标题 = Cost visibility，按钮 = Search / Reset（不回落中文）', title.includes('Cost visibility') && applyText.includes('Search') && resetText.includes('Reset'), {
    title,
    applyText,
    resetText,
  });
  const pageText = await page.getByTestId('employee-cost-report-page').innerText();
  const cjk = pageText.match(/[\u4e00-\u9fff]+/g) ?? [];
  record(ev, 'en 界面：整页无 CJK 泄漏（含汇总卡、按 scope / 按天表、分页与空态文案）', cjk.length === 0, {
    cjkSamples: cjk.slice(0, 12),
    pageTextSample: pageText.replace(/\s+/g, ' ').slice(0, 400),
  });
  await shot(RUN_DIR, page, ev, 'r16-14-cost-en');
  push(ev, '总结', 'PASS', { note: 'green baseline（C5 的日期筛选缺陷见 gaps / FAIL 条目）', falseGreenMode: FALSE_GREEN_MODE || 'off' });
});

/**
 * 日期筛选闭环（D1 修复后的回归）：日期可选、窗口生效、非法窗口就地提示。
 *
 * 这条用例此前挂着 P0 缺陷（CostFilterBar 把 YYYY-MM-DD 字符串直接塞进 antd 6
 * DatePicker 的 value，一点日历就 TypeError: Q(...).year is not a function，整页被
 * 错误边界接住）。修复后同一路径必须真跑通，所以这里断言三件事：
 *   ① 输入框写入日期后**页面不崩**（容器仍在、无 pageerror）、且 value 回显成所写日期
 *      —— 这一条正是「渲染期 dayjs 转换、onChange 写回字符串」的双向契约；
 *   ② 合法窗口（前 5 天 ~ 前 2 天）点「查询」→ 真请求带 from/to ISO，列表收窄到 5 行；
 *   ③ 非法窗口（from > to）点「查询」→ 就地 toast「开始时间不能晚于结束时间」、
 *      零请求、已渲染的列表与汇总原样保留（不进整页错误态）。
 */
test('R16-C5 日期筛选闭环：日期可选不崩、合法窗口生效、非法窗口就地提示且零请求', async ({ page }) => {
  await openZh(page);
  const captured = captureRequests(page);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await gotoCostPage(page);
  await expect(listRowLocator(page)).toHaveCount(20, { timeout: 25_000 });

  // ── ① 日期可选、不崩 ─────────────────────────────────────────────────
  mark('phase 1: pick dates (no crash)');
  noteClick(ev, 'click cost-filter-from → 点日历单元格 → 再点 cost-filter-to');
  await dateInput(page, 'cost-filter-from').click();
  await page.locator('.ant-picker-dropdown .ant-picker-cell-in-view').nth(4).click();
  await page.waitForTimeout(500);
  const aliveAfterPick = (await page.getByTestId('employee-cost-report-page').count()) === 1;
  const bodySample = (await page.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' '))).slice(0, 160);
  record(
    ev,
    '回归（D1）：点日历单元格后页面保持可用（容器仍在、无 pageerror、不再是「页面出错了」）',
    aliveAfterPick && pageErrors.length === 0,
    { aliveAfterPick, pageErrors, bodySample },
  );

  // ── ② 合法窗口生效 ───────────────────────────────────────────────────
  mark('phase 2: legal window applies');
  noteClick(ev, 'fill from=' + dayLabel(5) + ' / to=' + dayLabel(2) + '，点查询');
  await setDate(page, 'cost-filter-from', dayLabel(5));
  await setDate(page, 'cost-filter-to', dayLabel(2));
  const beforeLegal = captured.length;
  await applyAndWait(page);
  const legalRequests = captured.slice(beforeLegal).filter((r) => r.path === '/api/employee-cost-events');
  // 字面日期是**闭上界**：from 落当天 00:00，to 落当天 23:59:59.999（与后端
  // employee-usage-window.util.ts 同口径，也是 toQueryBound('to') 的落地形状）。
  const expectedFrom = new Date(dayLabel(5)).toISOString();
  const expectedTo = new Date(dayLabel(2) + 'T23:59:59.999Z').toISOString();
  // 期望值不手算：直接问真 PG「这个窗口里到底有几行、合计多少 RU」，再与 UI 对账。
  const pgWindow = await dbQuery<{ "n": string | number; "sum": string | number }>(
    stack!,
    'SELECT COUNT(*)::int AS "n", COALESCE(SUM("amount_ru"), 0)::text AS "sum" FROM "employee_cost_event" WHERE "created_at" >= $1::timestamptz AND "created_at" <= $2::timestamptz',
    [expectedFrom, expectedTo],
  );
  const pgCount = Number(pgWindow[0]?.n ?? -1);
  const pgSum = Number(pgWindow[0]?.sum ?? -1);
  await expect(listRowLocator(page)).toHaveCount(pgCount, { timeout: 25_000 });
  const legalParams = legalRequests[0] ? new URLSearchParams(legalRequests[0].search) : new URLSearchParams();
  record(
    ev,
    '回归（D1）：合法窗口（前 5 天 ~ 前 2 天）→ 请求带精确 from/to ISO，列表行数与真 PG 同窗计数一致',
    legalRequests.length === 1 &&
      legalParams.get('from') === expectedFrom &&
      legalParams.get('to') === expectedTo &&
      pgCount > 0 &&
      pgCount < 20 &&
      (await listRowLocator(page).count()) === pgCount,
    { legalRequests, expectedFrom, expectedTo, from: legalParams.get('from'), to: legalParams.get('to'), rows: await listRowLocator(page).count(), pgCount },
  );
  const legalTexts = await rowTexts(listRowLocator(page));
  const legalNumbers = await summaryNumbers(page);
  record(
    ev,
    '合法窗口下汇总同步收窄：总 RU / 条数与真 PG 同窗 SUM/COUNT 逐分一致',
    legalNumbers.total === pgSum.toFixed(4) && legalNumbers.count === String(pgCount),
    { ui: legalNumbers, pgSum, pgCount },
  );
  // P3 回归的判据：seed 的 5 条事件分布在 day5~day2，其中 day2 06:00Z 那条正是旧实现
  // （to=当天 00:00）漏掉的行。to 取闭上界后窗口必须覆盖全部 5 条、总额回到 20.0000。
  record(
    ev,
    '回归（P3）：字面日期 to 取闭上界——窗口覆盖全部 5 条 seed（含此前被漏掉的末日下午那条），总额 20.0000',
    pgCount === 5 && pgSum === 20 && legalNumbers.total === '20.0000' && legalNumbers.count === '5',
    { pgCount, pgSum, ui: legalNumbers, seedTotal: SEEDS.reduce((sum, seed) => sum + seed.amount, 0) },
  );

  // ── ③ 非法窗口：就地提示 + 零请求 + 读模型保留 ────────────────────────
  mark('phase 3: illegal window rejected locally');
  const beforeIllegal = captured.length;
  noteClick(ev, 'fill from=' + dayLabel(1) + ' / to=' + dayLabel(10) + '（from > to），点查询');
  await setDate(page, 'cost-filter-from', dayLabel(1));
  await setDate(page, 'cost-filter-to', dayLabel(10));
  await page.getByTestId('cost-filter-apply').click();
  // antd v6 的消息节点是 .ant-message-notice（v5 的 -content 已不存在，实测见 r16 调试）。
  const toast = page.locator('.ant-message .ant-message-notice');
  await expect(toast.first()).toBeVisible({ timeout: 10_000 });
  const toastText = (await toast.first().innerText()).replace(/\s+/g, ' ');
  record(ev, '非法时间窗（from > to）：就地提示「开始时间不能晚于结束时间」', toastText.includes('开始时间不能晚于结束时间'), { toastText });

  await page.waitForTimeout(1_200);
  record(ev, '非法时间窗：一次请求都没发（不打后端，也不进整页错误态）', captured.length === beforeIllegal, {
    beforeIllegal,
    afterIllegal: captured.length,
    newRequests: captured.slice(beforeIllegal),
  });
  const afterTexts = await rowTexts(listRowLocator(page));
  const afterNumbers = await summaryNumbers(page);
  record(
    ev,
    '非法时间窗：已渲染的列表与汇总原样保留（仍是合法窗口的行数与总额，不被清空、不回到空态）',
    afterTexts.length === legalTexts.length &&
      afterTexts[0] === legalTexts[0] &&
      afterNumbers.total === legalNumbers.total &&
      afterNumbers.count === legalNumbers.count,
    { beforeRows: legalTexts.length, afterRows: afterTexts.length, beforeTotal: legalNumbers.total, afterTotal: afterNumbers.total },
  );
  await shot(RUN_DIR, page, ev, 'r16-13-cost-date-window-toast');
  ev.gaps.push(
    'D1 已修并在此回归：日期筛选（日历选日 / 键盘输入 + 回显）不再崩页，合法窗口真的带 from/to ISO 打到后端并收窄列表（含 to 闭上界：to 落当天 23:59:59.999Z）；非法窗口仍走前端预校验（toast + 零请求 + 保留读模型）。',
  );
  ev.gaps.push(
    'P3 残余已消除并在此回归：toQueryBound 对字面日期分侧——from 落当天 00:00:00.000Z，to 落当天 23:59:59.999Z（含 to 闭上界，与后端 employee-usage-window.util.ts 同口径）；带时刻的 to 原样解析不被扩到当天末尾。实测窗口（前 5 天 ~ 前 2 天）现在覆盖全部 5 条 seed、总额 20.0000，此前被漏掉的末日下午那条已回到列表；UI 与真 PG 同窗 COUNT/SUM 逐分一致。',
  );
});

test.afterEach(async ({ request }, testInfo) => {
  void request;
  if (testInfo.status !== testInfo.expectedStatus) {
    if (ev) fail(ev, '用例失败：' + testInfo.title, { status: testInfo.status, errors: testInfo.errors?.map((e) => e.message) });
  }
});
