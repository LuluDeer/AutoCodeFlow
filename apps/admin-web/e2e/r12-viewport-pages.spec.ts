/**
 * CI-SKIP: 需本机真 PG/Redis 容器 + 真 Chromium + 生产构建产物，CI 无此基建；
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 * 手工执行：cd apps/admin-web && npx playwright test --config=playwright.r12-viewport-pages.config.ts
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- e2e 证据/响应形状逐点不同，宽松 JSON 面是刻意的 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startR10Stack } from './r10-stack.helper';

/**
 * 第十三批 · P1.5「其它管理页」四档视口真浏览器验收（L4）。
 *
 * 被测页：`/employees`（员工列表）与 `/employee-quota-layers`（配额层管理）。
 * 视口：1440×900（全列）/ 1024×768（紧凑列）/ 760×900（卡片）/ 375×812（单列卡片 + 44px 触控）。
 * 判据来源：docs/plan/employee-p1.5-design-lock.md §6.1-6.3 / §7.1 / §7.4。
 *
 * 栈：第十批真栈 helper（真 admin-api dist + 独立 PG 库 + docker Redis + vite preview 生产包
 * + Playwright Chromium），无 page.route / 无 mock。真 API 预置 2 员工 + 3 条配额层。
 * 端口由 node:net 现场挑空闲端口（ACF_R12_API_PORT / ACF_R12_WEB_PORT 可显式指定）。
 *
 * 反假绿：ACF_R12_FALSE_GREEN=scroll 或 cards 打开对应断言恒真开关，并由 fail-closed
 * 守卫强制整轮 exit 1（禁止产绿色报告）。证据落盘由 ACF_R12_RUN_DIR 指定。
 */
type Json = Record<string, any>;
type Stack = Awaited<ReturnType<typeof startR10Stack>>;
type PageKey = 'employees' | 'quotaLayers';

const RUN_DIR = process.env.ACF_R12_RUN_DIR ?? '/tmp/acf-browser-r13-viewport-pages';
const FALSE_GREEN_MODE = process.env.ACF_R12_FALSE_GREEN ?? '';
const TAUTOLOGY_SCROLL = FALSE_GREEN_MODE === 'scroll';
const TAUTOLOGY_CARDS = FALSE_GREEN_MODE === 'cards';
const RUN_TAG = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

const PAGES: Record<PageKey, {
  label: string;
  path: string;
  fullColumns: string[];
  compactColumns: string[];
  cardContainer: string;
  cardPrefix: string;
}> = {
  employees: {
    label: '员工列表',
    path: '/employees',
    fullColumns: ['名称', '岗位', '状态', '当前版本', '更新时间', '操作'],
    compactColumns: ['名称', '状态', '更新时间', '操作'],
    cardContainer: '[data-testid="employee-mobile-list"]',
    cardPrefix: 'employee-mobile-card-',
  },
  quotaLayers: {
    label: '配额层管理',
    path: '/employee-quota-layers',
    fullColumns: ['层级', '范围标识', '日上限', '30 天上限', '活跃上限', '更新时间', '操作'],
    compactColumns: ['层级', '范围标识', '日上限', '30 天上限', '活跃上限', '操作'],
    cardContainer: '[data-testid="quota-mobile-cards"]',
    cardPrefix: 'quota-mobile-card-',
  },
};

/** 四档主区内容宽（#main-content clientWidth 扣 padding）的验收下限。 */
const CONTENT_WIDTH_FLOOR: Record<number, number> = {
  1440: 1000,
  1024: 700,
  760: 600,
  375: 300,
};

interface AssertionRecord {
  name: string;
  status: 'PASS' | 'FAIL';
  detail: Json;
  at: string;
}

interface Evidence {
  file: string;
  pageKey?: PageKey;
  path: string;
  url: string;
  apiUrl: string;
  webUrl: string;
  database: string;
  browser: string;
  viewport: { width: number; height: number };
  startedAt: string;
  finishedAt?: string;
  assertions: AssertionRecord[];
  scrollWidth?: number;
  clientWidth?: number;
  scroll?: Json;
  keyColumns?: Json;
  cards?: Json;
  touch?: Json;
  screenshots: string[];
  gaps: string[];
}

let stack: Stack | undefined;
let bootError: string | undefined;
let apiPort = '';
let webPort = '';
let seed:
  | { employeeIds: string[]; employeeNamePrefix: string; quotaScopeIds: string[]; userId: number }
  | undefined;
const evidences = new Map<string, Evidence>();

function mkdir(): void {
  mkdirSync(RUN_DIR, { recursive: true });
}

function writeJson(name: string, value: unknown): void {
  mkdir();
  writeFileSync(join(RUN_DIR, name), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function createEvidence(
  file: string,
  pageKey: PageKey | undefined,
  viewport: { width: number; height: number },
): Evidence {
  const ev: Evidence = {
    file,
    pageKey,
    path: '',
    url: '',
    apiUrl: stack?.apiUrl ?? '',
    webUrl: stack?.webUrl ?? '',
    database: stack?.database ?? '',
    browser: 'Playwright Chromium（真浏览器，无 page.route / 无 mock）',
    viewport,
    startedAt: new Date().toISOString(),
    assertions: [],
    screenshots: [],
    gaps: [],
  };
  evidences.set(file, ev);
  return ev;
}

function push(ev: Evidence, name: string, status: 'PASS' | 'FAIL', detail: Json): void {
  ev.assertions.push({ name, status, detail, at: new Date().toISOString() });
}

function record(ev: Evidence, name: string, ok: boolean, detail: Json = {}): void {
  push(ev, name, ok ? 'PASS' : 'FAIL', detail);
  if (!ok) ev.gaps.push(`FAIL: ${name}`);
  expect.soft(ok, `${name}；evidence=${JSON.stringify(detail).slice(0, 800)}`).toBe(true);
}

async function shot(page: Page, ev: Evidence, name: string, fullPage: boolean): Promise<void> {
  mkdir();
  const file = join(RUN_DIR, `${name}.png`);
  await page.screenshot({ path: file, fullPage });
  ev.screenshots.push(file);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function allocatePorts(): Promise<[string, string]> {
  const presetApi = process.env.ACF_R12_API_PORT;
  const presetWeb = process.env.ACF_R12_WEB_PORT;
  if (presetApi && presetWeb) return [presetApi, presetWeb];
  for (let i = 0; i < 10; i += 1) {
    const a = await freePort();
    const b = await freePort();
    if (a !== b) return [String(a), String(b)];
  }
  throw new Error('无法找到两个不同的空闲端口');
}

async function apiFetch<T = Json>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  token?: string,
  data?: Json,
): Promise<{ status: number; body: T; raw: Json }> {
  const response = await fetch(`${stack!.apiUrl}/api${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text().catch(() => '');
  let raw: Json;
  try {
    raw = text ? JSON.parse(text) : {};
  } catch {
    raw = { parseError: text.slice(0, 300) };
  }
  return { status: response.status, body: ((raw?.data ?? raw) as T), raw };
}

async function browserLogin(page: Page, ev: Evidence): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('autoflow-lang', 'zh');
  });
  await page.goto(`${stack!.webUrl}/login`);
  await page.getByRole('textbox', { name: '用户名' }).fill('admin');
  await page.getByRole('textbox', { name: '密码' }).fill(stack!.adminPassword);
  await page.locator('form button[type="submit"]').click();
  await expect.poll(() => page.url(), { timeout: 30_000 }).not.toContain('/login');
  await expect.poll(
    async () => page.evaluate(() => localStorage.getItem('autoflow-auth')),
    { timeout: 30_000 },
  ).toBeTruthy();
  const readRole = async (): Promise<string> => {
    const raw = await page.evaluate(() => localStorage.getItem('autoflow-auth'));
    try {
      return String(JSON.parse(raw ?? '{}')?.state?.user?.role ?? '');
    } catch {
      return '';
    }
  };
  await expect.poll(readRole, { timeout: 30_000 }).toMatch(/^(admin|ADMIN)$/);
  record(ev, '浏览器真实登录 ADMIN', true, { url: page.url(), role: await readRole() });
}

async function waitForPageRows(page: Page): Promise<number> {
  return page.evaluate(() => document.querySelectorAll(
    '#main-content .ant-table-tbody tr.ant-table-row, #main-content [data-testid^="employee-mobile-card-"], #main-content [data-testid^="quota-mobile-card-"]',
  ).length);
}

async function gotoPage(page: Page, ev: Evidence, pageKey: PageKey): Promise<void> {
  await browserLogin(page, ev);
  await page.goto(`${stack!.webUrl}${PAGES[pageKey].path}`);
  ev.url = page.url();
  await expect.poll(() => waitForPageRows(page), { timeout: 30_000 }).toBeGreaterThan(0);
  record(ev, `${PAGES[pageKey].label} 真 API 数据已渲染`, true, {
    url: page.url(), rowsOrCards: await waitForPageRows(page),
  });
}

async function pageMetrics(page: Page): Promise<Json> {
  return page.evaluate(() => {
    const documentElement = document.documentElement;
    const body = document.body;
    const main = document.querySelector('#main-content') as HTMLElement | null;
    const mainRect = main?.getBoundingClientRect();
    const mainStyle = main ? getComputedStyle(main) : null;
    const contentWidth = main && mainStyle
      ? Math.round(mainRect!.width - parseFloat(mainStyle.paddingLeft) - parseFloat(mainStyle.paddingRight))
      : null;
    return {
      documentElement: { scrollWidth: documentElement.scrollWidth, clientWidth: documentElement.clientWidth },
      body: { scrollWidth: body.scrollWidth, clientWidth: body.clientWidth },
      innerWidth: window.innerWidth,
      dpr: window.devicePixelRatio,
      main: mainRect ? { width: Math.round(mainRect.width), height: Math.round(mainRect.height) } : null,
      contentWidth,
    };
  });
}

/** 无页面横向滚动；tautology 模式下断言恒真，但 fail-closed 守卫在 R12-5 强制转红。 */
async function recordNoScroll(ev: Evidence, page: Page, label: string): Promise<Json> {
  const scroll = await pageMetrics(page);
  const actual = scroll.documentElement.scrollWidth <= scroll.documentElement.clientWidth
    && scroll.body.scrollWidth <= scroll.body.clientWidth;
  ev.scroll = scroll;
  ev.scrollWidth = scroll.documentElement.scrollWidth;
  ev.clientWidth = scroll.documentElement.clientWidth;
  record(ev, `${label} 无页面横向滚动`, TAUTOLOGY_SCROLL || actual, {
    ...scroll,
    tautology: TAUTOLOGY_SCROLL,
    changedAssertion: TAUTOLOGY_SCROLL ? 'TAUTOLOGY_SCROLL || actual' : undefined,
  });
  return scroll;
}

/** 真横向滚动容器（overflow-x:auto/scroll 且 scrollWidth > clientWidth）与潜在裁切。 */
async function overflowProbe(page: Page): Promise<Json> {
  return page.evaluate(() => {
    const main = document.querySelector('#main-content');
    if (!main) return { scrollContainers: [], clipped: [] };
    const containers: Json[] = [];
    const clipped: Json[] = [];
    for (const element of Array.from(main.querySelectorAll('*'))) {
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const overflow = element.scrollWidth - element.clientWidth;
      if (overflow <= 1) continue;
      const item = {
        tag: element.tagName.toLowerCase(),
        cls: String(element.className ?? '').slice(0, 120),
        testid: element.getAttribute('data-testid'),
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        overflow,
        overflowX: style.overflowX,
      };
      if (style.overflowX === 'auto' || style.overflowX === 'scroll') containers.push(item);
      else clipped.push(item);
    }
    containers.sort((a, b) => Number(b.overflow) - Number(a.overflow));
    clipped.sort((a, b) => Number(b.overflow) - Number(a.overflow));
    return { scrollContainers: containers.slice(0, 20), clipped: clipped.slice(0, 20) };
  });
}

async function recordNoInnerScroll(ev: Evidence, page: Page, label: string): Promise<void> {
  const result = await overflowProbe(page);
  record(ev, `${label} 无内部横向滚动容器`, result.scrollContainers.length === 0, result);
}

async function columnProbe(page: Page): Promise<Json> {
  return page.evaluate(() => {
    const root = document.querySelector('#main-content');
    if (!root) return { tableCount: 0, tableVisible: false, headers: [], rowCount: 0, cellCount: 0 };
    const tables = Array.from(root.querySelectorAll('.ant-table'));
    const visibleTable = tables.find((table) => {
      const rect = table.getBoundingClientRect();
      const style = getComputedStyle(table);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    }) ?? null;
    const scoped = visibleTable ?? tables[0] ?? null;
    const headers = scoped
      ? Array.from(scoped.querySelectorAll('.ant-table-thead th')).map((th) => {
        const rect = th.getBoundingClientRect();
        const style = getComputedStyle(th);
        return {
          text: (th.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 50),
          display: style.display,
          visibility: style.visibility,
          width: Math.round(rect.width),
        };
      })
      : [];
    const firstRow = scoped?.querySelector('.ant-table-tbody tr.ant-table-row');
    return {
      tableCount: tables.length,
      tableVisible: !!visibleTable,
      headers,
      rowCount: scoped ? scoped.querySelectorAll('.ant-table-tbody tr.ant-table-row').length : 0,
      cellCount: firstRow ? firstRow.querySelectorAll('td').length : 0,
    };
  });
}

function keyColumnSummary(probe: Json, required: string[]): Json {
  const headers: Json[] = probe.headers ?? [];
  const rows = required.map((key) => {
    const header = headers.find((h) => String(h.text).includes(key));
    return {
      key,
      found: !!header,
      display: header?.display ?? null,
      visibility: header?.visibility ?? null,
      width: header?.width ?? null,
    };
  });
  const missing = rows.filter((row) => !row.found).map((row) => row.key);
  const hidden = rows
    .filter((row) => row.found && (row.display === 'none' || row.visibility === 'hidden' || Number(row.width) <= 0))
    .map((row) => row.key);
  return { required, rows, missing, hidden, displayNoneCount: hidden.length, allHeaders: headers };
}

async function cardProbe(page: Page, pageKey: PageKey): Promise<Json> {
  const spec = PAGES[pageKey];
  return page.evaluate(({ containerSelector, cardPrefix }) => {
    const root = document.querySelector('#main-content') ?? document.body;
    const container = root.querySelector(containerSelector) as HTMLElement | null;
    const containerRect = container?.getBoundingClientRect();
    const containerStyle = container ? getComputedStyle(container) : null;
    const containerFound = !!container;
    const containerVisible = !!container && !!containerRect && containerRect.width > 0 && containerRect.height > 0
      && containerStyle?.display !== 'none' && containerStyle?.visibility !== 'hidden';
    const cards = container
      ? Array.from(container.querySelectorAll(`[data-testid^="${cardPrefix}"]`)).filter((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
      })
      : [];
    const tables = Array.from(root.querySelectorAll('.ant-table'));
    const tableVisible = tables.some((table) => {
      const rect = table.getBoundingClientRect();
      const style = getComputedStyle(table);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    });
    return {
      containerFound,
      containerVisible,
      containerWidth: containerRect ? Math.round(containerRect.width) : null,
      containerHeight: containerRect ? Math.round(containerRect.height) : null,
      cardCount: cards.length,
      cardSample: cards.slice(0, 3).map((element) => ({
        testid: element.getAttribute('data-testid'),
        text: (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
      })),
      tableCount: tables.length,
      tableVisible,
    };
  }, { containerSelector: spec.cardContainer, cardPrefix: spec.cardPrefix });
}

/**
 * 375×812 §6.1 触控目标：主区内可见可用的交互控件逐项测量。
 *
 * 只量**叶子**目标：.ant-pagination-item 里包着 <a>、.ant-select 里包着搜索 <input>，
 * 父节点与子节点是同一个命中区。父子都算会重复计数，且内层 22px 的搜索 input 会被
 * 误判成「过小的独立目标」——真正可点的是 44px 的 Select 根节点。
 * display:none 的桌面 DOM（表格 / 桌面工具条）不参与。
 */
async function touchProbe(page: Page): Promise<Json> {
  return page.evaluate(() => {
    const root = document.querySelector('#main-content') ?? document.body;
    const selector = [
      'button', '[role="button"]', 'a[href]', 'input:not([type="hidden"])', 'select', 'textarea',
      '.ant-select', '.ant-pagination-item', '.ant-pagination-prev', '.ant-pagination-next',
    ].join(',');
    const matched = Array.from(root.querySelectorAll(selector));
    // Select / Picker 的根节点才是可点控件，内部的搜索 input 是它的子部件（22px 高）；
    // 子部件不单独计分，否则 44px 的根节点会被自己的子节点举报成「过小」。
    const outermostControl = matched.filter((element) => {
      const wrapper = element.closest('.ant-select, .ant-picker');
      return !wrapper || wrapper === element;
    });
    // 分页 li 里包着 a：同一个命中区只量最内层（a），避免父子重复计数。
    const leafOnly = outermostControl.filter((element) =>
      !outermostControl.some((other) => other !== element && element.contains(other)));
    const targets: Json[] = [];
    for (const element of leafOnly) {
      // 文本输入量它的**控件根**：<input> 只是 .ant-input-affix-wrapper / .ant-input-number
      // 内部的一层（22px 高），真正被点的是外面那个 32/44px 的盒子。
      const measured = (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA')
        ? (element.closest('.ant-input-affix-wrapper, .ant-input-number, .ant-picker') ?? element)
        : element;
      const rect = measured.getBoundingClientRect();
      const style = getComputedStyle(measured);
      if (rect.width <= 0 || rect.height <= 0 || style.display === 'none' || style.visibility === 'hidden') continue;
      if (element.getAttribute('aria-hidden') === 'true') continue;
      const disabled = element.hasAttribute('disabled')
        || element.getAttribute('aria-disabled') === 'true'
        || (element as HTMLButtonElement).disabled === true;
      targets.push({
        tag: element.tagName.toLowerCase(),
        measuredTag: measured === element ? null : measured.tagName.toLowerCase(),
        measuredClass: measured === element ? null : String(measured.className).slice(0, 80),
        testid: element.getAttribute('data-testid'),
        text: ((element as HTMLElement).innerText || element.getAttribute('aria-label') || '')
          .replace(/\s+/g, ' ').trim().slice(0, 40),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        disabled,
      });
    }
    const active = targets.filter((target) => !target.disabled);
    const small = active.filter((target) => Number(target.width) < 44 || Number(target.height) < 44);
    const under24 = active.filter((target) => Number(target.width) < 24 || Number(target.height) < 24);
    return {
      total: targets.length,
      active: active.length,
      smallCount: small.length,
      small: small.slice(0, 30),
      under24Count: under24.length,
      under24: under24.slice(0, 20),
      targets: active.slice(0, 40),
      touchToken: getComputedStyle(document.documentElement).getPropertyValue('--acf-touch-target').trim(),
    };
  });
}

async function evaluateViewport(page: Page, ev: Evidence, pageKey: PageKey, width: number): Promise<void> {
  const info = PAGES[pageKey];

  const scroll = await recordNoScroll(ev, page, `${pageKey}@${width}`);
  record(ev, `${pageKey}@${width} 主区未塌陷`, Number(scroll.contentWidth ?? 0) >= CONTENT_WIDTH_FLOOR[width], {
    contentWidth: scroll.contentWidth,
    floor: CONTENT_WIDTH_FLOOR[width],
    main: scroll.main,
  });

  await recordNoInnerScroll(ev, page, `${pageKey}@${width}`);

  const columns = await columnProbe(page);
  const expectedColumns = width === 1440 ? info.fullColumns : info.compactColumns;
  const keyCols = keyColumnSummary(columns, expectedColumns);
  ev.keyColumns = { ...keyCols, rowCount: columns.rowCount, cellCount: columns.cellCount, tableVisible: columns.tableVisible };
  if (width >= 1024) {
    record(ev, `${pageKey}@${width} 关键列可见且无 display:none`, keyCols.missing.length === 0
      && keyCols.displayNoneCount === 0 && columns.tableVisible && columns.rowCount > 0, {
      keyCols, rowCount: columns.rowCount, cellCount: columns.cellCount,
    });
    if (width === 1440) {
      record(ev, `${pageKey}@1440 全列可见（无收列）`, columns.headers.length === expectedColumns.length, {
        headerCount: columns.headers.length, expected: expectedColumns.length, headers: columns.headers,
      });
    }
  }

  const cards = await cardProbe(page, pageKey);
  ev.cards = cards;

  if (width < 1024) {
    const cardOk = cards.containerFound && cards.containerVisible && cards.cardCount > 0 && !cards.tableVisible;
    record(ev, `${pageKey}@${width} 表格卡片化（卡片容器可见且 Table 非主展示）`,
      TAUTOLOGY_CARDS || cardOk, { ...cards, tautology: TAUTOLOGY_CARDS });
    record(ev, `${pageKey}@${width} 卡片含关键字段`, cardOk
      && cards.cardSample.some((sample: Json) => String(sample.text).length > 0), cards);
  } else {
    record(ev, `${pageKey}@${width} 桌面档不渲染移动卡片容器`, !cards.containerFound, cards);
  }

  if (width === 375) {
    const touch = await touchProbe(page);
    ev.touch = touch;
    const critical = (touch.targets as Json[]).filter((t) => !t.disabled);
    const allCompliant = touch.smallCount === 0 && critical.length > 0;
    record(ev, '375 主区可见触控目标 ≥44×44', allCompliant, touch);
  } else {
    const touch = await touchProbe(page);
    ev.touch = touch;
    // 设计锁 §6.3：桌面最小 24×24px（触屏 44 只在 ≤768 要求）。
    record(ev, `${width} 主区可见点击区 ≥24×24`, touch.under24Count === 0 && touch.active > 0, {
      under24Count: touch.under24Count, under24: touch.under24, active: touch.active,
    });
  }
}

function attachTestResult(ev: Evidence, testInfo: { title: string }): void {
  ev.path = testInfo.title;
  ev.finishedAt = new Date().toISOString();
  writeJson(ev.file, ev);
}

test.beforeAll(async () => {
  mkdir();
  try {
    [apiPort, webPort] = await allocatePorts();
    stack = await startR10Stack({ apiPort, webPort });
  } catch (error) {
    bootError = error instanceof Error ? error.message : String(error);
    writeJson('stack-error.json', { at: new Date().toISOString(), error: bootError });
    throw error;
  }
  try {
    const login = await apiFetch<{ accessToken?: string }>(
      'POST', '/auth/login', undefined, { username: 'admin', password: stack.adminPassword },
    );
    const token = login.body?.accessToken;
    if (login.status !== 200 && login.status !== 201) throw new Error(`登录失败 status=${login.status}`);
    if (!token) throw new Error('登录响应无 accessToken');

    const employeeNamePrefix = `R12 视口验收-${RUN_TAG}`;
    const employeeIds: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const created = await apiFetch<{ id?: string }>('POST', '/employees', token, {
        name: `${employeeNamePrefix}-${i + 1}`,
        title: `四档视口验收工位 ${i + 1}`,
      });
      const id = created.body?.id;
      if (created.status !== 201 || !id) throw new Error(`造员工失败 status=${created.status}`);
      employeeIds.push(id);
    }
    // 给第一个员工造版本并发布，让「当前版本」列有真实值。
    const draft = await apiFetch<{ id?: string }>('POST', `/employees/${employeeIds[0]}/versions`, token, {});
    const versionId = draft.body?.id;
    if ((draft.status !== 201 && draft.status !== 200) || !versionId) {
      throw new Error(`造草稿版本失败 status=${draft.status}`);
    }
    const published = await apiFetch('POST', `/employees/${employeeIds[0]}/versions/${versionId}/publish`, token, {});
    if (published.status !== 201 && published.status !== 200) throw new Error(`发布版本失败 status=${published.status}`);

    const username = `r12_viewport_${RUN_TAG}`.replace(/[^A-Za-z0-9_]/g, '_');
    const user = await apiFetch<{ id?: number }>('POST', '/users', token, {
      username,
      email: `${username}@example.invalid`,
      password: 'Str0ng!Passw0rd',
      role: 'user',
    });
    const userId = Number(user.body?.id);
    if (user.status !== 201 || !Number.isInteger(userId) || userId <= 0) {
      throw new Error(`造用户失败 status=${user.status}`);
    }

    // 配额层写入要求目标对象真实存在：user 用刚建的用户，employee 用刚建的员工。
    const quotaSeeds = [
      { scope: 'user', scopeId: String(userId), body: { dailyRuns: 100, monthlyRuns: 1000, maxActive: 5 } },
      { scope: 'employee', scopeId: employeeIds[0], body: { dailyRuns: 20, monthlyRuns: 200, maxActive: 2 } },
      { scope: 'employee', scopeId: employeeIds[1], body: { dailyRuns: 5, monthlyRuns: 50, maxActive: 1 } },
    ];
    for (const item of quotaSeeds) {
      const put = await apiFetch(
        'PUT', `/employee-quota-layers/${item.scope}/${encodeURIComponent(item.scopeId)}`, token, item.body,
      );
      if (put.status !== 200 && put.status !== 201) {
        throw new Error(`造配额层失败 scope=${item.scope} status=${put.status} raw=${JSON.stringify(put.raw).slice(0, 200)}`);
      }
    }
    const quotaScopeIds = quotaSeeds.map((item) => item.scopeId);
    const quotaList = await apiFetch<{ total?: number }>('GET', '/employee-quota-layers?page=1&pageSize=20', token);
    if (Number(quotaList.body?.total ?? 0) < 3) throw new Error(`配额层种子不足 total=${quotaList.body?.total}`);

    seed = { employeeIds, employeeNamePrefix, quotaScopeIds, userId };
    writeJson('seed.json', { at: new Date().toISOString(), ...seed, note: '真 API 预置：2 员工（1 个已发布版本）+ 3 条配额层' });
  } catch (error) {
    bootError = error instanceof Error ? error.message : String(error);
    writeJson('seed-error.json', { at: new Date().toISOString(), error: bootError });
    throw error;
  }
});

test.afterAll(async () => {
  try {
    await stack?.cleanup();
  } catch (error) {
    writeJson('stack-cleanup-error.json', { at: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) });
  }
  const list = Array.from(evidences.values());
  const statuses = list.flatMap((ev) => ev.assertions.map((a) => a.status));
  writeJson('run-summary.json', {
    at: new Date().toISOString(),
    runTag: RUN_TAG,
    apiPort,
    webPort,
    database: stack?.database ?? '',
    bootError,
    stackBooted: !!stack,
    seeded: !!seed,
    falseGreenMode: FALSE_GREEN_MODE,
    viewportDir: RUN_DIR,
    evidenceFiles: Array.from(evidences.keys()),
    assertionCount: statuses.length,
    assertionPass: statuses.filter((s) => s === 'PASS').length,
    assertionFail: statuses.filter((s) => s === 'FAIL').length,
  });
});

async function runViewportCase(
  page: Page, testInfo: { title: string }, pageKey: PageKey, viewport: { width: number; height: number },
): Promise<void> {
  const ev = createEvidence(`evidence-${pageKey}-${viewport.width}.json`, pageKey, viewport);
  try {
    await gotoPage(page, ev, pageKey);
    await evaluateViewport(page, ev, pageKey, viewport.width);
    await shot(page, ev, `r12-${pageKey}-${viewport.width}-viewport`, false);
    await shot(page, ev, `r12-${pageKey}-${viewport.width}-full`, true);
  } catch (error) {
    push(ev, `${pageKey}@${viewport.width} 用例执行`, 'FAIL', { error: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    attachTestResult(ev, testInfo);
  }
}

const VIEWPORTS: Array<{ width: number; height: number }> = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 760, height: 900 },
  { width: 375, height: 812 },
];

for (const viewport of VIEWPORTS) {
  test.describe(`R12 ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });
    test(`${viewport.width} 员工列表四档视口验收`, async ({ page }, testInfo) => {
      await runViewportCase(page, testInfo, 'employees', viewport);
    });
    test(`${viewport.width} 配额层管理四档视口验收`, async ({ page }, testInfo) => {
      await runViewportCase(page, testInfo, 'quotaLayers', viewport);
    });
  });
}

// ── 反假绿：恒真开关必须转红 ─────────────────────────────────────────────
test.describe('R12-5 反假绿守卫', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('无横向滚动 / 卡片存在断言恒真时 fail-closed 强制转红', async ({ page }, testInfo) => {
    const ev = createEvidence('evidence-anti-false-green.json', undefined, { width: 1440, height: 900 });
    try {
      await gotoPage(page, ev, 'employees');
      const scroll = await pageMetrics(page);
      const actual = scroll.documentElement.scrollWidth <= scroll.documentElement.clientWidth
        && scroll.body.scrollWidth <= scroll.body.clientWidth;
      const asserted = TAUTOLOGY_SCROLL || actual;
      ev.scroll = scroll;
      ev.scrollWidth = scroll.documentElement.scrollWidth;
      ev.clientWidth = scroll.documentElement.clientWidth;
      record(ev, '无横向滚动断言（恒真开关受控）', asserted, {
        ...scroll,
        tautology: TAUTOLOGY_SCROLL,
        expression: TAUTOLOGY_SCROLL ? 'TAUTOLOGY_SCROLL || actual' : 'actual',
      });

      if (FALSE_GREEN_MODE === 'scroll' || FALSE_GREEN_MODE === 'cards') {
        push(ev, '反假绿 fail-closed：恒真模式必须转红', 'FAIL', {
          mode: FALSE_GREEN_MODE,
          expected: 'RED',
          observed: 'RED（恒真断言 + fail-closed 守卫强制判失败）',
        });
        writeJson('anti-false-green.json', {
          at: new Date().toISOString(),
          mode: FALSE_GREEN_MODE,
          changedAssertion: FALSE_GREEN_MODE === 'scroll'
            ? '无页面横向滚动 -> TAUTOLOGY_SCROLL || actual'
            : '表格卡片化（卡片容器可见且 Table 非主展示）-> TAUTOLOGY_CARDS || cardOk',
          expected: 'RED',
          observed: 'RED（fail-closed guard）',
          expectedExitCode: 1,
          note: '该模式仅用于反假绿；Playwright 退出码必须为 1，禁止产绿色报告。',
        });
        expect.soft(false, '反假绿：恒真模式必须转红，禁止假绿').toBe(true);
      } else if (FALSE_GREEN_MODE === 'touch24') {
        // 触控断言反向证明：把配额层页 24×24 的修复 CSS 在页面里抵消掉，
        // 真实测量必须重新出现 <24 的目标 —— 证明「≥24×24」不是恒真断言。
        await gotoPage(page, ev, 'quotaLayers');
        await page.addStyleTag({
          content: '.quota-layers-page .ant-typography-copy{min-width:0;min-height:0;display:inline}',
        });
        const mutated = await touchProbe(page);
        ev.touch = mutated;
        const wouldFail = mutated.under24Count > 0;
        push(ev, '反假绿 fail-closed：抵消修复后 ≥24 断言必须转红', 'FAIL', {
          mode: 'touch24',
          under24Count: mutated.under24Count,
          under24: mutated.under24,
          assertionWouldBeRed: wouldFail,
        });
        writeJson('anti-false-green.json', {
          at: new Date().toISOString(),
          mode: 'touch24',
          changedAssertion: '主区可见点击区 ≥24×24（抵消 .ant-typography-copy 的 24×24 修复）',
          measuredUnder24: mutated.under24Count,
          sample: mutated.under24,
          expected: 'RED',
          observed: wouldFail ? 'RED（同一断言在无修复时确为假）' : 'GREEN（断言无法证伪 —— 判定为假绿）',
          expectedExitCode: 1,
        });
        expect.soft(wouldFail, '反假绿：抵消修复后 ≥24 断言必须为假').toBe(true);
        expect.soft(false, '反假绿：touch24 反证模式整体必须转红').toBe(true);
      } else {
        writeJson('anti-false-green.json', {
          at: new Date().toISOString(),
          mode: FALSE_GREEN_MODE || 'normal',
          changedAssertion: '无（正常模式）',
          expected: 'GREEN or RED by real assertions',
          note: '恒真反证需带 ACF_R12_FALSE_GREEN=scroll | cards | touch24 单独运行，且必须 exit 1。',
        });
      }
    } catch (error) {
      push(ev, '反假绿用例执行', 'FAIL', { error: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      attachTestResult(ev, testInfo);
    }
  });
});
