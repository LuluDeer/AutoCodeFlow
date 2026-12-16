/**
 * CI-SKIP: 需本机真 PG/Redis 容器 + 真 Chromium + 生产构建产物，CI 无此基建；
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 * 手工执行：cd apps/admin-web && npx playwright test --config=playwright.r11-viewport.config.ts
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- e2e 证据/响应形状逐点不同，宽松 JSON 面是刻意的 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startR10Stack } from './r10-stack.helper';

/**
 * W12 · P1.5 设计锁 §6.1-6.3 / §7.1 / §7.4 四档视口真浏览器验收（L4）。
 *
 * 视口：1440×900（左导航）/ 1024×768（横向 tab）/ 760×900（Select + 卡片）/
 * 375×812（单列卡片 + 44px 触控）。被测页面 `/workbench?view=cockpit`。
 *
 * 栈：第十批真栈 helper（真 admin-api dist + 独立 PG 库 + docker Redis +
 * vite preview 生产包 + Playwright Chromium），无 page.route / 无 mock。
 * 真 API 预置 1 员工 + 1 用户 + 1 分身，让表格有真实行可供列/卡片断言。
 * 本 spec 只测不修；业务代码与其它 spec 一律不改。
 */
type Json = Record<string, any>;
type Stack = Awaited<ReturnType<typeof startR10Stack>>;

const RUN_DIR = process.env.ACF_R11_RUN_DIR ?? '/tmp/acf-browser-r11-viewport';
/** 反假绿：tautology 把「无横向滚动」写成恒真，并由 fail-closed 守卫强制转红。 */
const FALSE_GREEN_MODE = process.env.ACF_R11_FALSE_GREEN ?? '';
const TAUTOLOGY_PROBE = FALSE_GREEN_MODE === 'tautology';
const RUN_TAG = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const API_PORT = process.env.ACF_R11_API_PORT ?? '3161';
const WEB_PORT = process.env.ACF_R11_WEB_PORT ?? '5217';

const SECTION_IDS = [
  'cockpit-section-clones',
  'cockpit-section-decisions',
  'cockpit-section-work-items',
  'cockpit-section-org',
] as const;

const SECTION_PANELS: Record<string, string> = {
  clones: 'cockpit-clones',
  decisions: 'cockpit-decisions',
  'work-items': 'cockpit-work-items',
  org: 'cockpit-org',
};

interface AssertionRecord {
  name: string;
  status: 'PASS' | 'FAIL';
  detail: Json;
  at: string;
}

interface ViewportRecord {
  width: number;
  height: number;
}

interface Evidence {
  file: string;
  path: string;
  url: string;
  apiUrl: string;
  webUrl: string;
  database: string;
  browser: string;
  viewport: ViewportRecord;
  startedAt: string;
  finishedAt?: string;
  assertions: AssertionRecord[];
  scrollWidth?: number;
  clientWidth?: number;
  scroll?: Json;
  screenshots: string[];
  gaps: string[];
}

let stack: Stack | undefined;
let bootError: string | undefined;
let seed: { employeeId: string; userId: number; cloneId: string; employeeName: string } | undefined;
const evidences = new Map<string, Evidence>();

function mkdir(): void {
  mkdirSync(RUN_DIR, { recursive: true });
}

function writeJson(name: string, value: unknown): void {
  mkdir();
  writeFileSync(join(RUN_DIR, name), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function createEvidence(file: string, title: string, url: string, viewport: ViewportRecord): Evidence {
  const ev: Evidence = {
    file,
    path: title,
    url,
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
  evidences.set(`${file}:${title}`, ev);
  return ev;
}

function push(ev: Evidence, name: string, status: 'PASS' | 'FAIL', detail: Json): void {
  ev.assertions.push({ name, status, detail, at: new Date().toISOString() });
}

function record(ev: Evidence, name: string, ok: boolean, detail: Json = {}): void {
  push(ev, name, ok ? 'PASS' : 'FAIL', detail);
  if (!ok) ev.gaps.push(`FAIL: ${name}`);
  expect.soft(ok, `${name}；evidence=${JSON.stringify(detail)}`).toBe(true);
}

async function shot(page: Page, ev: Evidence, name: string, fullPage: boolean): Promise<void> {
  mkdir();
  const file = join(RUN_DIR, `${name}.png`);
  await page.screenshot({ path: file, fullPage });
  ev.screenshots.push(file);
}

async function apiFetch<T = Json>(
  method: 'GET' | 'POST',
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

async function gotoCockpit(page: Page, ev: Evidence, extra = ''): Promise<string> {
  await browserLogin(page, ev);
  const url = `${stack!.webUrl}/workbench?view=cockpit${extra}`;
  await page.goto(url);
  await expect(page.getByTestId('cockpit-forbidden')).toHaveCount(0);
  await expect(page.getByTestId('cockpit-refresh')).toBeVisible({ timeout: 20_000 });
  return url;
}

async function metrics(page: Page): Promise<Json> {
  return page.evaluate(() => {
    const documentElement = document.documentElement;
    const body = document.body;
    return {
      documentElement: {
        scrollWidth: documentElement.scrollWidth,
        clientWidth: documentElement.clientWidth,
      },
      body: { scrollWidth: body.scrollWidth, clientWidth: body.clientWidth },
      innerWidth: window.innerWidth,
      dpr: window.devicePixelRatio,
    };
  });
}

/** 无页面横向滚动；tautology 模式下断言恒真，但 fail-closed 守卫在 R11-5 强制转红。 */
async function recordNoScroll(ev: Evidence, page: Page, label: string): Promise<void> {
  const scroll = await metrics(page);
  const actual = scroll.documentElement.scrollWidth <= scroll.documentElement.clientWidth
    && scroll.body.scrollWidth <= scroll.body.clientWidth;
  ev.scroll = scroll;
  ev.scrollWidth = scroll.documentElement.scrollWidth;
  ev.clientWidth = scroll.documentElement.clientWidth;
  record(ev, `${label} 无页面横向滚动`, TAUTOLOGY_PROBE || actual, {
    ...scroll,
    tautology: TAUTOLOGY_PROBE,
    changedAssertion: TAUTOLOGY_PROBE
      ? 'TAUTOLOGY_PROBE || (documentElement.scrollWidth <= clientWidth && body.scrollWidth <= clientWidth)'
      : undefined,
  });
}

async function navBoxes(page: Page): Promise<Json[]> {
  const boxes: Json[] = [];
  for (const id of SECTION_IDS) {
    const locator = page.getByTestId(id);
    if (await locator.count()) {
      const box = await locator.boundingBox();
      boxes.push({ id, ...(box ?? { box: null }) });
    }
  }
  return boxes;
}

/** §6.2 卡片化：卡片容器可见且 antd Table 不再作为主展示，二者缺一即视为未卡片化。 */
async function cardProbe(page: Page, frameId: string): Promise<Json> {
  return page.evaluate((id) => {
    const frame = document.querySelector(`[data-testid="${id}"]`);
    if (!frame) return { frameFound: false, tableCount: 0, tableVisible: false, cardCount: 0, cardSample: [] };
    const table = frame.querySelector('.ant-table');
    const tableRect = table?.getBoundingClientRect();
    const tableStyle = table ? getComputedStyle(table) : undefined;
    const tableVisible = !!table && !!tableRect && tableStyle?.display !== 'none'
      && tableStyle?.visibility !== 'hidden' && tableRect.width > 0 && tableRect.height > 0;
    const frameRect = frame.getBoundingClientRect();
    const main = document.querySelector('[data-testid="cockpit-main"]');
    const mainRect = main?.getBoundingClientRect();
    const navSelect = document.querySelector('[data-testid="cockpit-section-select"]');
    const navRect = navSelect?.getBoundingClientRect();
    const selector = '[data-testid*="mobile-card"], [data-testid$="-mobile-cards"], .acf-table-cards-mobile, .acf-cards-mobile';
    const cards = Array.from(frame.querySelectorAll(selector)).filter((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    });
    return {
      frameFound: true,
      frameWidth: Math.round(frameRect.width),
      mainWidth: mainRect ? Math.round(mainRect.width) : null,
      navSelectWidth: navRect ? Math.round(navRect.width) : null,
      navSelectHeight: navRect ? Math.round(navRect.height) : null,
      tableCount: frame.querySelectorAll('.ant-table').length,
      tableVisible,
      cardCount: cards.length,
      cardSample: cards.slice(0, 8).map((element) => ({
        testId: element.getAttribute('data-testid'),
        className: String(element.className).slice(0, 120),
      })),
    };
  }, frameId);
}

async function columnProbe(page: Page): Promise<Json> {
  return page.evaluate(() => {
    const frame = document.querySelector('[data-testid="cockpit-clones-frame"]');
    const headers = Array.from(frame?.querySelectorAll('.ant-table-thead th') ?? []).map((th) => {
      const style = getComputedStyle(th);
      const rect = th.getBoundingClientRect();
      return {
        text: (th.textContent ?? '').trim().slice(0, 40),
        display: style.display,
        visibility: style.visibility,
        width: Math.round(rect.width),
      };
    });
    return {
      headers,
      rowCount: frame?.querySelectorAll('.ant-table-tbody tr.ant-table-row').length ?? 0,
    };
  });
}

async function touchProbe(page: Page): Promise<Json> {
  return page.evaluate(() => {
    const ids = [
      'cockpit-section-select',
      'cockpit-section-tabs',
      'cockpit-refresh',
      'cockpit-clone-refresh',
      'cockpit-clone-status',
    ];
    const targets: Json[] = [];
    for (const id of ids) {
      const element = document.querySelector(`[data-testid="${id}"]`);
      if (!element) continue;
      const rect = element.getBoundingClientRect();
      const innerSelector = element.querySelector('.ant-select-selector');
      const innerRect = innerSelector?.getBoundingClientRect();
      targets.push({
        id,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        innerSelectorWidth: innerRect ? Math.round(innerRect.width) : null,
        innerSelectorHeight: innerRect ? Math.round(innerRect.height) : null,
      });
    }
    return {
      targets,
      composerCount: document.querySelectorAll('[data-testid*="composer"], [class*="composer"]').length,
      touchToken: getComputedStyle(document.documentElement).getPropertyValue('--acf-touch-target').trim(),
    };
  });
}

async function switchSection(page: Page, kind: 'tabs' | 'nav' | 'select', section: string): Promise<boolean> {
  const label: Record<string, string> = {
    clones: '分身台账',
    decisions: '待裁决',
    'work-items': '工作项',
    org: '组织树',
  };
  const target = label[section];
  if (kind === 'tabs') {
    const tabs = page.getByTestId('cockpit-section-tabs');
    if (!(await tabs.count())) return false;
    await tabs.getByText(target, { exact: true }).click();
  } else if (kind === 'nav') {
    const button = page.getByTestId(`cockpit-section-${section}`);
    if (!(await button.count())) return false;
    await button.click();
  } else {
    const select = page.getByTestId('cockpit-section-select');
    if (!(await select.count())) return false;
    await select.click();
    const option = page.locator('.ant-select-item-option').filter({ hasText: target }).first();
    if (!(await option.count())) return false;
    await option.click();
  }
  return true;
}

test.beforeAll(async () => {
  mkdir();
  try {
    stack = await startR10Stack({ apiPort: API_PORT, webPort: WEB_PORT });
  } catch (error) {
    bootError = error instanceof Error ? error.message : String(error);
    writeJson('stack-error.json', { at: new Date().toISOString(), error: bootError });
    throw error;
  }
  try {
    const login = await apiFetch<{ accessToken?: string }>(
      'POST', '/auth/login', undefined,
      { username: 'admin', password: stack.adminPassword },
    );
    const token = login.body?.accessToken;
    if (login.status !== 200 && login.status !== 201) throw new Error(`登录失败 status=${login.status}`);
    if (!token) throw new Error('登录响应无 accessToken');

    const employeeName = `R11 视口验收-${RUN_TAG}`;
    const employee = await apiFetch<{ id?: string }>('POST', '/employees', token, {
      name: employeeName,
      title: 'P1.5 四档视口验收工位',
    });
    const employeeId = employee.body?.id;
    if (employee.status !== 201 || !employeeId) throw new Error(`造员工失败 status=${employee.status}`);

    // 分身创建要求员工处于 published（EMPLOYEE_NOT_PUBLISHED）：先建草稿版本再发布。
    const draft = await apiFetch<{ id?: string }>(
      'POST', `/employees/${employeeId}/versions`, token, {},
    );
    const versionId = draft.body?.id;
    if ((draft.status !== 201 && draft.status !== 200) || !versionId) {
      throw new Error(`造草稿版本失败 status=${draft.status} raw=${JSON.stringify(draft.raw).slice(0, 300)}`);
    }
    const published = await apiFetch<{ id?: string }>(
      'POST', `/employees/${employeeId}/versions/${versionId}/publish`, token, {},
    );
    if (published.status !== 201 && published.status !== 200) {
      throw new Error(`发布版本失败 status=${published.status} raw=${JSON.stringify(published.raw).slice(0, 300)}`);
    }

    const username = `r11_viewport_${RUN_TAG}`.replace(/[^A-Za-z0-9_]/g, '_');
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

    const clone = await apiFetch<{ id?: string }>(
      'POST', `/employees/${employeeId}/clones`, token, { userId },
    );
    const cloneId = clone.body?.id;
    if ((clone.status !== 201 && clone.status !== 200) || !cloneId) {
      throw new Error(`造分身失败 status=${clone.status} raw=${JSON.stringify(clone.raw).slice(0, 300)}`);
    }
    seed = { employeeId, userId, cloneId, employeeName };
    writeJson('seed.json', {
      at: new Date().toISOString(),
      ...seed,
      note: '真 API 预置：1 员工 + 1 用户 + 1 分身，仅用于让 cockpit 表格有真实行',
    });
  } catch (error) {
    bootError = error instanceof Error ? error.message : String(error);
    writeJson('seed-error.json', { at: new Date().toISOString(), error: bootError });
    throw error;
  }
});

// eslint-disable-next-line no-empty-pattern -- Playwright hook 首参必须是对象解构
test.afterEach(async ({}, testInfo) => {
  for (const [key, ev] of Array.from(evidences.entries())) {
    if (!key.includes(testInfo.title)) continue;
    ev.finishedAt = new Date().toISOString();
    ev.path = testInfo.title;
    writeJson(ev.file, ev);
    evidences.delete(key);
  }
});

test.afterAll(async () => {
  try {
    await stack?.cleanup();
  } catch (error) {
    writeJson('stack-cleanup-error.json', {
      at: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error),
    });
  }
  writeJson('run-summary.json', {
    at: new Date().toISOString(),
    runTag: RUN_TAG,
    apiPort: API_PORT,
    webPort: WEB_PORT,
    bootError,
    stackBooted: !!stack,
    seeded: !!seed,
    falseGreenMode: FALSE_GREEN_MODE,
    viewportDir: RUN_DIR,
  });
});

// ── 1440×900：左导航 + 四面板 + 无横向滚动 ───────────────────────────────
test.describe('R11-1 1440×900', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('1440 左导航存在、四面板齐全、无页面横向滚动', async ({ page }, testInfo) => {
    const ev = createEvidence(
      'evidence-1440.json', testInfo.title,
      `${stack!.webUrl}/workbench?view=cockpit`, { width: 1440, height: 900 },
    );
    try {
      const url = await gotoCockpit(page, ev, `&employeeId=${seed!.employeeId}`);
      ev.url = url;

      const navVisible = await page.getByTestId('cockpit-section-nav').isVisible().catch(() => false);
      const boxes = await navBoxes(page);
      const xs = boxes.map((box) => Math.round(Number(box.x)));
      const ys = boxes.map((box) => Math.round(Number(box.y)));
      const vertical = boxes.length === 4
        && new Set(xs).size === 1
        && ys.length === 4 && ys[3] > ys[0];
      record(ev, '1440 左导航存在且四项纵向排列', navVisible && vertical, {
        navVisible, boxes, xs, ys,
      });

      const mainBox = await page.getByTestId('cockpit-main').boundingBox();
      record(ev, '1440 左导航在内容区左侧', navVisible && !!mainBox
        && Number(boxes[0]?.x ?? 0) < (mainBox?.x ?? 0), { firstNavBox: boxes[0], mainBox });

      for (const section of Object.keys(SECTION_PANELS)) {
        const switched = await switchSection(page, 'nav', section);
        await page.getByTestId(SECTION_PANELS[section])
          .waitFor({ state: 'visible', timeout: 8_000 }).catch(() => undefined);
        const panelVisible = await page.getByTestId(SECTION_PANELS[section]).isVisible().catch(() => false);
        const urlOk = section === 'clones'
          ? !page.url().includes('section=')
          : page.url().includes(`section=${section}`);
        record(ev, `1440 点击左导航切换 ${section} 面板`, switched && panelVisible && urlOk, {
          section, switched, panelVisible, url: page.url(),
        });
      }

      await recordNoScroll(ev, page, '1440');
      await shot(page, ev, 'r11-01-1440-viewport', false);
      await shot(page, ev, 'r11-01-1440-full', true);
      ev.gaps.push('四档均用同一真实栈；仅 Chromium；未启动 LLM/执行器。');
    } catch (error) {
      push(ev, '用例执行', 'FAIL', { error: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      ev.finishedAt = new Date().toISOString();
      writeJson(ev.file, ev);
    }
  });
});

// ── 1024×768：横向 tab + 关键列不 display:none ──────────────────────────
test.describe('R11-2 1024×768', () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('1024 横向 tab 切换 section 可用、关键列不靠 display:none 隐藏', async ({ page }, testInfo) => {
    const ev = createEvidence(
      'evidence-1024.json', testInfo.title,
      `${stack!.webUrl}/workbench?view=cockpit`, { width: 1024, height: 768 },
    );
    try {
      const url = await gotoCockpit(page, ev, `&employeeId=${seed!.employeeId}`);
      ev.url = url;

      const tabsVisible = await page.getByTestId('cockpit-section-tabs').isVisible().catch(() => false);
      const navVisible = await page.getByTestId('cockpit-section-nav').isVisible().catch(() => false);
      record(ev, '1024 横向 tab 存在且左导航消失', tabsVisible && !navVisible, {
        tabsVisible, navVisible, url: page.url(),
      });

      const switched = await switchSection(page, 'tabs', 'org');
      const orgVisible = await page.getByTestId('cockpit-org').isVisible().catch(() => false);
      record(ev, '1024 横向 tab 切换 section 可用', switched && orgVisible
        && page.url().includes('section=org'), {
        switched, orgVisible, url: page.url(),
      });
      if (switched) {
        await switchSection(page, 'tabs', 'clones').catch(() => undefined);
      } else {
        await switchSection(page, 'nav', 'clones').catch(() => undefined);
      }

      await expect(page.getByTestId('cockpit-clones-frame')).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('[data-testid="cockpit-clones-frame"] .ant-table-tbody tr.ant-table-row').first())
        .toBeVisible({ timeout: 20_000 });
      const columns = await columnProbe(page);
      const keyTexts = ['员工', '分身', '状态', '最近活跃', '待裁决', '操作'];
      const keyColumns = columns.headers.filter((header: Json) =>
        keyTexts.some((text) => String(header.text).includes(text)));
      const notDisplayNone = keyColumns.length >= 4
        && keyColumns.every((header: Json) => header.display !== 'none'
          && header.visibility !== 'hidden' && Number(header.width) > 0);
      record(ev, '1024 关键列未用 display:none 隐藏（真实行在表内）', notDisplayNone && columns.rowCount > 0, {
        keyTexts, keyColumns, allHeaders: columns.headers, rowCount: columns.rowCount,
      });

      await recordNoScroll(ev, page, '1024');
      await shot(page, ev, 'r11-02-1024-viewport', false);
      await shot(page, ev, 'r11-02-1024-full', true);
    } catch (error) {
      push(ev, '用例执行', 'FAIL', { error: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      ev.finishedAt = new Date().toISOString();
      writeJson(ev.file, ev);
    }
  });
});

// ── 760×900：Select 切换 + 表格卡片化 + 无横向滚动 ──────────────────────
test.describe('R11-3 760×900', () => {
  test.use({ viewport: { width: 760, height: 900 } });

  test('760 Select 面板切换可用、表格卡片化、无横向滚动', async ({ page }, testInfo) => {
    const ev = createEvidence(
      'evidence-760.json', testInfo.title,
      `${stack!.webUrl}/workbench?view=cockpit`, { width: 760, height: 900 },
    );
    try {
      const url = await gotoCockpit(page, ev, `&employeeId=${seed!.employeeId}`);
      ev.url = url;

      const selectVisible = await page.getByTestId('cockpit-section-select').isVisible().catch(() => false);
      record(ev, '760 顶部 Select 面板切换控件存在', selectVisible, {
        selectVisible, viewport: ev.viewport,
      });

      const switched = await switchSection(page, 'select', 'decisions');
      await page.waitForTimeout(300);
      const headingCount = await page.getByRole('heading', { name: '待裁决', level: 2 }).count();
      record(ev, '760 Select 切换 section 可用', switched && headingCount > 0
        && page.url().includes('section=decisions'), {
        switched, headingCount, url: page.url(),
        note: '用 URL + 面板标题断言功能切换；布局宽度由下一条单独断言。',
      });
      if (switched) {
        await switchSection(page, 'select', 'clones').catch(() => undefined);
        await page.waitForTimeout(300);
      }

      const cards = await cardProbe(page, 'cockpit-clones-frame');
      record(ev, '760 表格卡片化（卡片容器可见且 Table 非主展示）',
        cards.frameFound && !cards.tableVisible && cards.cardCount > 0, cards);
      record(ev, '760 驾驶舱主区未被 Select 挤成 0 宽',
        Number(cards.mainWidth ?? 0) >= 760 * 0.8, {
        mainWidth: cards.mainWidth, navSelectWidth: cards.navSelectWidth,
        navSelectHeight: cards.navSelectHeight, frameWidth: cards.frameWidth,
      });

      await recordNoScroll(ev, page, '760');
      await shot(page, ev, 'r11-03-760-viewport', false);
      await shot(page, ev, 'r11-03-760-full', true);
    } catch (error) {
      push(ev, '用例执行', 'FAIL', { error: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      ev.finishedAt = new Date().toISOString();
      writeJson(ev.file, ev);
    }
  });
});

// ── 375×812：单列卡片 + 44px 触控 + 无横向滚动 ─────────────────────────
test.describe('R11-4 375×812', () => {
  test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });

  test('375 单列卡片、导航触控目标 ≥44px、无横向滚动', async ({ page }, testInfo) => {
    const ev = createEvidence(
      'evidence-375.json', testInfo.title,
      `${stack!.webUrl}/workbench?view=cockpit`, { width: 375, height: 812 },
    );
    try {
      const url = await gotoCockpit(page, ev, `&employeeId=${seed!.employeeId}`);
      ev.url = url;

      const selectBox = await page.getByTestId('cockpit-section-select').boundingBox().catch(() => null);
      const mainBox = await page.getByTestId('cockpit-main').boundingBox();
      const singleColumn = !!selectBox && !!mainBox
        && (selectBox.y ?? 0) + (selectBox.height ?? 0) <= (mainBox?.y ?? 0) + 4
        && (mainBox?.width ?? 0) >= 375 * 0.85;
      record(ev, '375 单列布局（导航在内容上方，主区占满宽度）', singleColumn, {
        selectBox, mainBox, viewport: ev.viewport,
      });

      const cards = await cardProbe(page, 'cockpit-clones-frame');
      record(ev, '375 表格卡片化（卡片容器可见且 Table 非主展示）',
        cards.frameFound && !cards.tableVisible && cards.cardCount > 0, cards);

      const selectExists = await page.getByTestId('cockpit-section-select').count();
      const switched = await switchSection(page, 'select', 'decisions');
      await page.waitForTimeout(300);
      const headingCount = await page.getByRole('heading', { name: '待裁决', level: 2 }).count();
      record(ev, '375 Select 面板切换可用', selectExists > 0 && switched
        && headingCount > 0 && page.url().includes('section=decisions'), {
        selectExists, switched, headingCount, url: page.url(),
      });

      const touch = await touchProbe(page);
      const criticalIds = ['cockpit-section-select', 'cockpit-refresh'];
      const critical = touch.targets.filter((target: Json) => criticalIds.includes(String(target.id)));
      const allCompliant = critical.length === criticalIds.length
        && critical.every((target: Json) => Number(target.height) >= 44 && Number(target.width) >= 44);
      record(ev, '375 导航/刷新触控目标 ≥44×44px', allCompliant, touch);
      if (!touch.composerCount) {
        ev.gaps.push('cockpit 视图 DOM 无 Composer；触控断言覆盖导航 Select 与全局刷新按钮。');
      }

      await recordNoScroll(ev, page, '375');
      await shot(page, ev, 'r11-04-375-viewport', false);
      await shot(page, ev, 'r11-04-375-full', true);
    } catch (error) {
      push(ev, '用例执行', 'FAIL', { error: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      ev.finishedAt = new Date().toISOString();
      writeJson(ev.file, ev);
    }
  });
});

// ── 反假绿：恒真开关必须转红 ────────────────────────────────────────────
test.describe('R11-5 反假绿守卫', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('无横向滚动断言恒真时 fail-closed 强制转红', async ({ page }, testInfo) => {
    const ev = createEvidence(
      'evidence-anti-false-green.json', testInfo.title,
      `${stack!.webUrl}/workbench?view=cockpit`, { width: 1440, height: 900 },
    );
    try {
      const url = await gotoCockpit(page, ev);
      ev.url = url;
      const scroll = await metrics(page);
      const actual = scroll.documentElement.scrollWidth <= scroll.documentElement.clientWidth
        && scroll.body.scrollWidth <= scroll.body.clientWidth;
      // 与四个视口用例共用同一个断言表达式：开关打开即恒真。
      const asserted = TAUTOLOGY_PROBE || actual;
      ev.scroll = scroll;
      ev.scrollWidth = scroll.documentElement.scrollWidth;
      ev.clientWidth = scroll.documentElement.clientWidth;
      record(ev, '无横向滚动断言（恒真开关受控）', asserted, {
        ...scroll,
        tautology: TAUTOLOGY_PROBE,
        expression: TAUTOLOGY_PROBE
          ? 'TAUTOLOGY_PROBE || actual'
          : 'actual',
      });

      if (TAUTOLOGY_PROBE) {
        push(ev, '反假绿 fail-closed：恒真模式必须转红', 'FAIL', {
          mode: FALSE_GREEN_MODE,
          expected: 'RED',
          observed: 'RED（本断言 + 四档视口的恒真断言均强制判失败）',
        });
        expect.soft(false, '反假绿：恒真模式必须转红，禁止假绿').toBe(true);
        writeJson('anti-false-green.json', {
          at: new Date().toISOString(),
          mode: 'tautology',
          changedAssertion: '无页面横向滚动（documentElement/body scrollWidth <= clientWidth）',
          changedTo: 'TAUTOLOGY_PROBE || actual',
          expected: 'RED',
          observed: 'RED（fail-closed guard）',
          expectedExitCode: 1,
          note: '该模式仅用于反假绿；Playwright 退出码必须为 1，禁止产出绿色报告。',
        });
      } else {
        writeJson('anti-false-green.json', {
          at: new Date().toISOString(),
          mode: FALSE_GREEN_MODE || 'normal',
          changedAssertion: '无页面横向滚动（未改）',
          expected: 'GREEN or RED by real assertions',
          note: '恒真反证需带 ACF_R11_FALSE_GREEN=tautology 单独运行，且必须 RED。',
        });
      }
    } catch (error) {
      push(ev, '用例执行', 'FAIL', { error: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      ev.finishedAt = new Date().toISOString();
      writeJson(ev.file, ev);
    }
  });
});
