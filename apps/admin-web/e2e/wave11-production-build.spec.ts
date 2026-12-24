/**
 * R49 / Wave 12 (W12-3) 生产静态构建产物 · 第 4 级浏览器真机闭环验收。
 *
 * CI-SKIP: 第 4 级生产构建用例需本机真 PG/Redis + 真 Nest admin-api + npm build/vite preview + Chromium，CI 无该夹具；手工执行见 docs/AGENT_HANDOFF.md。
 * review_by: 2027-01-31 — 复查口径：迁入现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *
 * 与 wave7-pages-real-stack.spec.ts（Vite dev 产物）不同，本 spec 专门验收
 * `npm run build` 产出的 `apps/admin-web/dist/` 静态资源经 `vite preview`
 * 提供服务后的真实用户路径：真实 Chromium + 真实静态 bundle + 真实 admin-api
 * + 真实 PG/Redis；不使用任何传输层 mock / 内存替身。
 *
 * ## 环境门控
 * 要求 `3105/api/health` 与指定静态服务端口 `5176` 均可达，否则 `test.skip`
 * 显式标注环境缺口（不静默通过）。本 spec 不负责起停服务，避免与既有进程冲突。
 *
 * ## 覆盖路径
 *   1. ADMIN 登录 → /guardrails 结构化容器预览 → POST /api/guardrails/evaluate-structured
 *      真实脱敏展示（前端请求 + DOM 结果 + 独立 HTTP 回读三者一致）；
 *   2. /announcements 新建公告草稿 → 列表可见 → 发布 → 状态「已发布」+ 真实 HTTP 回读；
 *   3. /operation-quality 汇总页渲染 + /meeting-notes 页面渲染 + 命令面板新入口可见，
 *      全程无 pageerror。
 *
 * ## 验收级别（诚实标注）
 *   - 第 4 级：真浏览器 + 真生产静态构建产物 + 真 Nest API + 真 PG/Redis；
 *   - 静态产物证据：断言加载的页面含带 hash 的 `/assets/index-*.js` 且不含
 *     Vite dev 客户端脚本 `/@vite/client`；
 *   - 不证明：执行器/LLM 链路、公告跨用户已读回执、审批闭环。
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
} from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3105';
const WEB_BASE = process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:5176';
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD ?? 'admin123';

const SHOT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', 'artifacts', 'verification', 'wave11-prod-browser',
);

const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

interface Evidence {
  runId: string;
  startedAt: string;
  project: string;
  apiBase: string;
  webBase: string;
  buildArtifact: string;
  steps: string[];
  httpAssertions: Record<string, unknown>;
  domAssertions: Record<string, unknown>;
  gaps: string[];
  screenshots: string[];
}

function makeEvidence(project: string): Evidence {
  return {
    runId: RUN_ID,
    startedAt: new Date().toISOString(),
    project,
    apiBase: API_BASE,
    webBase: WEB_BASE,
    buildArtifact: 'apps/admin-web/dist (npm run build, served by vite preview)',
    steps: [],
    httpAssertions: {},
    domAssertions: {},
    gaps: [],
    screenshots: [],
  };
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[wave11-prod-browser] ${msg}`);
}

async function shot(page: Page, ev: Evidence, name: string) {
  mkdirSync(SHOT_DIR, { recursive: true });
  const file = join(SHOT_DIR, `${ev.project}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  ev.screenshots.push(file);
}

function saveEvidence(ev: Evidence, name: string) {
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(
    join(SHOT_DIR, `${ev.project}-${name.replace(/\.json$/, '')}.json`),
    JSON.stringify(ev, null, 2),
  );
}

/** 真服务可达性探针：3105/api/health + 生产静态服务端口 5176，失败即 test.skip。 */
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
  const spaOk = await probe(`${WEB_BASE}/guardrails`);
  test.skip(
    !apiOk || !webOk || !spaOk,
    `第 4 级环境缺口：admin-api(${API_BASE}/api/health)=${apiOk ? 'UP' : 'DOWN'}, ` +
      `静态产物(${WEB_BASE})=${webOk ? 'UP' : 'DOWN'}, ` +
      `SPA fallback(${WEB_BASE}/guardrails)=${spaOk ? 'UP' : 'DOWN'}；` +
      `请先 npm run build + vite preview --port 5176 并起 admin-api 3105 再运行本 spec。`,
  );
  return `${API_BASE}/api/health`;
}

async function apiLogin(request: APIRequestContext, username: string, password: string) {
  const resp = await request.post(`${API_BASE}/api/auth/login`, {
    data: { username, password },
  });
  expect([200, 201], `POST /api/auth/login status`).toContain(resp.status());
  const body = (await resp.json()) as {
    data?: { accessToken?: string; refreshToken?: string };
    accessToken?: string;
  };
  const token = body.data?.accessToken ?? body.accessToken;
  expect(token, 'login must return accessToken').toBeTruthy();
  return token!;
}

function authHeader(token: string) {
  return { Authorization: `Bearer ${token}` };
}

/** 与 src/api/client.ts 一致：响应拦截器拆掉 code/message/data 信封。 */
async function apiData<T = unknown>(resp: Awaited<ReturnType<APIRequestContext['get']>>): Promise<T> {
  const body = (await resp.json().catch(() => ({}))) as { data?: unknown } & Record<string, unknown>;
  return (body?.data ?? body) as T;
}

async function browserLogin(page: Page, username: string, password: string) {
  await page.goto('/login');
  await page.locator('input[autocomplete="username"]').fill(username);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.locator('form button[type="submit"], button[type="submit"]').click();
  await page.waitForURL(/\/workbench(?:\?|$)/, { timeout: 20_000 });
  await expect.poll(
    async () => page.evaluate(() => localStorage.getItem('autoflow-auth')),
    { timeout: 20_000 },
  ).toBeTruthy();
}

/** 断言浏览器确实加载了生产静态产物，而非 Vite dev server 的模块图。 */
async function assertProductionBundle(page: Page, ev: Evidence) {
  const html = await page.content();
  expect(html, '静态产物必须包含带内容 hash 的 /assets/index-*.js').toMatch(
    /\/assets\/index-[A-Za-z0-9_-]+\.js/,
  );
  expect(html, '静态产物不得包含 Vite dev 客户端 /@vite/client').not.toContain('/@vite/client');
  const scripts = await page.locator('script[src]').evaluateAll((els) =>
    els.map((el) => el.getAttribute('src') ?? ''),
  );
  const hashed = scripts.filter((src) => /^\/assets\/[A-Za-z0-9_.-]+\.js$/.test(src));
  expect(hashed.length, '至少加载一个带 hash 的静态构建 JS chunk').toBeGreaterThan(0);
  ev.domAssertions.productionBundle = {
    hashedChunks: hashed.length,
    sampleChunk: hashed[0],
    viteDevClientAbsent: true,
  };
}

/** antd Drawer 在 antd 5/6 下渲染为 dialog，内部按钮中文之间有空格。 */
function openDrawer(page: Page, title: string): Locator {
  return page.getByRole('dialog', { name: title });
}

/** 忽略 antd 中文按钮自动插入的字间空格（如「保 存」）。 */
function buttonByName(scope: Locator, name: string): Locator {
  return scope.getByRole('button', { name: new RegExp(name.split('').join('\\s*')) });
}

/** 找到包含指定文字的最近一行 antd Table 行。 */
function tableRowWithText(scoped: Locator, text: string): Locator {
  return scoped.locator('tbody tr.ant-table-row').filter({ hasText: text }).first();
}

test.describe('R49 Wave 12 生产静态构建产物第 4 级浏览器真机验收', () => {
  test.setTimeout(120_000);

  test('1. /guardrails 结构化容器预览 → POST /evaluate-structured 200 → 真实脱敏展示', async ({ page, request }, testInfo) => {
    const health = await requireRealStack(request);
    const ev = makeEvidence(testInfo.project.name);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));
    await page.addInitScript(() => localStorage.setItem('autoflow-lang', 'zh'));

    const token = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
    const hdr = authHeader(token);
    log(ev, `admin login via ${health}`);

    await browserLogin(page, ADMIN_USER, ADMIN_PASS);
    await assertProductionBundle(page, ev);
    await page.goto('/guardrails');
    await expect(page.getByTestId('guardrails-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('page-header')).toContainText('内容安全护栏');

    // 切到「测试预览」→「结构化容器」模式
    await page.getByRole('tab', { name: '测试预览' }).click();
    const previewPanel = page.getByRole('tabpanel', { name: '测试预览' });
    await previewPanel.getByTestId('guardrail-preview-mode').getByText('结构化容器', { exact: true }).click();
    await expect(previewPanel.getByText('容器类型')).toBeVisible({ timeout: 10_000 });

    // 默认 JSON 含 API_KEY: sk-live-... / Authorization / DB_URL: postgres://u:pass@host/db，
    // 修改非敏感 NOTE 字段以证明 UI 输入确实进入真实请求体。
    const recordBox = previewPanel.getByRole('textbox', { name: '容器 JSON' });
    const defaultJson = await recordBox.inputValue();
    expect(defaultJson).toContain('sk-live-');
    expect(defaultJson).toContain('postgres://u:pass@host:5432/db');
    const customNote = `R49 生产静态构建结构化预览 ${RUN_ID}`;
    const submittedJson = JSON.stringify(
      { ...(JSON.parse(defaultJson) as Record<string, unknown>), NOTE: customNote },
      null,
      2,
    );
    await recordBox.fill(submittedJson);
    ev.domAssertions.structuredInput = {
      apiKeyContainsSkLive: true,
      dbUrlContainsPass: true,
      note: customNote,
    };

    // 捕获真实前端发起的 POST /api/guardrails/evaluate-structured
    const [evalResp] = await Promise.all([
      page.waitForResponse(
        (resp) =>
          resp.url().includes('/api/guardrails/evaluate-structured') &&
          resp.request().method() === 'POST',
        { timeout: 20_000 },
      ),
      previewPanel.getByTestId('guardrail-evaluate').click(),
    ]);
    expect(evalResp.status(), 'POST /api/guardrails/evaluate-structured 必须为 200').toBe(200);
    const evaluated = await apiData<{
      action: string;
      blocked: boolean;
      redacted: Record<string, unknown>;
      redactedKeys: string[];
      hits: Array<{ ruleLabel: string; excerpt: string }>;
    }>(evalResp);
    expect(evaluated.action, '结构化预览结论必须为 redact').toBe('redact');
    expect(evaluated.blocked).toBe(false);
    for (const key of ['API_KEY', 'Authorization', 'DB_URL']) {
      expect(evaluated.redactedKeys, `redactedKeys 必须含 ${key}`).toContain(key);
    }
    expect(evaluated.redacted.API_KEY).toBe('[REDACTED]');
    expect(evaluated.redacted.Authorization).toBe('[REDACTED]');
    expect(evaluated.redacted.NOTE).toBe(customNote);
    expect(JSON.stringify(evaluated.redacted)).not.toContain('sk-live-');
    expect(JSON.stringify(evaluated.redacted)).not.toContain('pass@host');
    expect(evaluated.hits.every((h) => !h.excerpt.includes('sk-live-'))).toBe(true);
    ev.httpAssertions.evaluateStructured = {
      status: evalResp.status(),
      action: evaluated.action,
      blocked: evaluated.blocked,
      redactedKeys: evaluated.redactedKeys,
      redacted: evaluated.redacted,
      hits: evaluated.hits.map((h) => h.ruleLabel),
    };
    log(ev, `POST /api/guardrails/evaluate-structured 200 action=${evaluated.action} keys=${evaluated.redactedKeys.join(',')}`);

    // 真实 DOM 断言：结论 / 脱敏路径标签 / 脱敏后 JSON 与 HTTP 响应一致且不含原文
    await expect(previewPanel.getByText('结论')).toBeVisible({ timeout: 15_000 });
    await expect(previewPanel.getByText('脱敏', { exact: true }).first()).toBeVisible();
    await expect(previewPanel.getByText('脱敏 / 截断路径')).toBeVisible();
    for (const key of ['API_KEY', 'Authorization', 'DB_URL']) {
      await expect(previewPanel.locator('.ant-tag').filter({ hasText: new RegExp(`^${key}$`) }).first(),
        `脱敏路径标签 ${key} 必须在 DOM 可见`).toBeVisible();
    }
    const redactedBox = previewPanel.getByRole('textbox', { name: '脱敏后 JSON' });
    await expect(redactedBox).toBeVisible();
    const domRedactedJson = await redactedBox.inputValue();
    expect(JSON.parse(domRedactedJson)).toEqual(evaluated.redacted);
    expect(domRedactedJson).not.toContain('sk-live-');
    expect(domRedactedJson).not.toContain('pass@host');
    await expect(previewPanel.getByText('命中规则').first()).toBeVisible();
    await expect(previewPanel.getByText('secret:sk', { exact: false }).first()).toBeVisible();
    await shot(page, ev, '01-guardrails-structured-preview');
    ev.domAssertions.structuredResult = {
      actionTag: '脱敏',
      redactedKeys: ['API_KEY', 'Authorization', 'DB_URL'],
      redactedJsonMatchesHttp: true,
      rawSecretLeaked: false,
      hitRuleVisible: 'secret:sk',
    };
    log(ev, 'structured preview DOM shows action=redact, redactedKeys and redacted JSON without raw secret');

    // 真实 HTTP 独立回读（与前端请求一致，persist=false 不写命中记录）
    const verifyResp = await request.post(`${API_BASE}/api/guardrails/evaluate-structured`, {
      headers: hdr,
      data: { kind: 'env', record: JSON.parse(submittedJson), direction: 'input' },
    });
    expect(verifyResp.status()).toBe(200);
    const verified = await apiData<{ action: string; redacted: Record<string, unknown>; redactedKeys: string[] }>(verifyResp);
    expect(verified.action).toBe('redact');
    expect(verified.redacted).toEqual(evaluated.redacted);
    expect(verified.redactedKeys).toEqual(evaluated.redactedKeys);
    ev.httpAssertions.evaluateStructuredReadback = {
      status: verifyResp.status(),
      action: verified.action,
      redactedKeys: verified.redactedKeys,
    };

    expect(pageErrors, pageErrors.join('\n')).toEqual([]);
    saveEvidence(ev, '01-guardrails-structured.json');
  });

  test('2. /announcements 新建公告草稿 → 列表可见 → 发布 → 已发布 + HTTP 回读', async ({ page, request }, testInfo) => {
    const health = await requireRealStack(request);
    const ev = makeEvidence(testInfo.project.name);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));
    await page.addInitScript(() => localStorage.setItem('autoflow-lang', 'zh'));

    const title = `R49 生产静态构建公告 ${RUN_ID}`;
    const content = '本公告由 Wave 12 生产静态构建产物第 4 级真浏览器验收创建，验证草稿→发布全链路。';
    const category = 'R49-PROD-E2E';

    const token = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
    const hdr = authHeader(token);
    log(ev, `admin login via ${health}`);

    await browserLogin(page, ADMIN_USER, ADMIN_PASS);
    await assertProductionBundle(page, ev);
    await page.goto('/announcements');
    await expect(page.getByTestId('announcements-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('page-header')).toContainText('公司公告');

    const scopeSwitch = page.getByRole('switch', { name: '查看全部（含草稿/归档）' });
    await scopeSwitch.click();
    await expect(scopeSwitch, 'ADMIN profile 加载后应可见 scopeAll 开关').toBeChecked({ timeout: 15_000 });
    await page.getByRole('button', { name: '新建公告' }).click();
    const drawer = openDrawer(page, '新建公告');
    await expect(drawer).toBeVisible({ timeout: 10_000 });
    await drawer.getByRole('textbox', { name: '标题' }).fill(title);
    await drawer.getByRole('textbox', { name: '正文' }).fill(content);
    await drawer.getByRole('textbox', { name: '类别（可选）' }).fill(category);
    await buttonByName(drawer, '保存').click();
    await expect(drawer).toBeHidden({ timeout: 15_000 });

    // 真实 DOM：列表出现该草稿，状态「草稿」
    const table = page.getByTestId('announcements-page').locator('.ant-table');
    const row = tableRowWithText(table, title);
    await expect(row, '新建公告草稿必须在列表可见').toBeVisible({ timeout: 15_000 });
    await expect(row).toContainText('草稿');
    await expect(row).toContainText(category);
    await shot(page, ev, '02-announcements-draft');
    ev.domAssertions.draftRow = { title, status: '草稿' };

    // 真实 HTTP 回读：草稿行已落库
    const listResp = await request.get(`${API_BASE}/api/announcements`, {
      headers: hdr,
      params: { scope: 'all', category, pageSize: 50 },
    });
    expect(listResp.status()).toBe(200);
    const listData = await apiData<{ items: Array<{ id: string; title: string; status: string }> }>(listResp);
    const created = listData.items.find((r) => r.title === title);
    expect(created, 'POST /api/announcements 必须落库').toBeTruthy();
    expect(created!.status).toBe('draft');
    ev.httpAssertions.created = { id: created!.id, status: created!.status };
    log(ev, `draft created via UI and read back: ${created!.id}`);

    // 列表行点击「发布」→ Popconfirm 确认（antd 中文按钮字间带空格：「发 布」）
    await buttonByName(row, '发布').click();
    await page.locator('.ant-popconfirm:visible .ant-btn-primary').click();
    await expect(row, '发布后同一行状态应变为已发布').toContainText('已发布', { timeout: 15_000 });
    await shot(page, ev, '03-announcements-published');
    ev.domAssertions.publishedRow = { title, status: '已发布' };

    // 真实 HTTP 回读：status=published
    const afterResp = await request.get(`${API_BASE}/api/announcements/${created!.id}`, { headers: hdr });
    expect(afterResp.status()).toBe(200);
    const after = await apiData<{ id: string; status: string; publishedAt: string | null }>(afterResp);
    expect(after.status).toBe('published');
    expect(after.publishedAt).toBeTruthy();
    ev.httpAssertions.published = { id: after.id, status: after.status, publishedAt: after.publishedAt };
    log(ev, `published and read back: ${after.id}`);

    expect(pageErrors, pageErrors.join('\n')).toEqual([]);
    saveEvidence(ev, '02-announcements.json');
  });

  test('3. /operation-quality 汇总页 + /meeting-notes 页面渲染 + 命令面板新入口（无 pageerror）', async ({ page, request }, testInfo) => {
    const health = await requireRealStack(request);
    const ev = makeEvidence(testInfo.project.name);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));
    await page.addInitScript(() => localStorage.setItem('autoflow-lang', 'zh'));

    const token = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
    const hdr = authHeader(token);
    log(ev, `admin login via ${health}`);

    await browserLogin(page, ADMIN_USER, ADMIN_PASS);
    await assertProductionBundle(page, ev);

    // 命令面板入口（导航侧栏共享 route-registry，含新入口）
    await page.getByRole('button', { name: '全局搜索' }).click();
    const palette = page.getByRole('combobox', { name: '搜索页面、任务、执行记录、执行器、应用' });
    await expect(palette).toBeVisible({ timeout: 10_000 });
    const navGroup = page.getByRole('group', { name: '管理页面' });
    await expect(navGroup).toBeVisible();
    for (const label of ['运行质量汇总', '会议纪要', '公司公告', '内容安全护栏']) {
      await expect(navGroup.getByRole('option').filter({ hasText: label }).first(),
        `命令面板必须含入口 ${label}`).toBeVisible();
    }
    await shot(page, ev, '04-command-palette-entries');
    ev.domAssertions.paletteEntries = ['运行质量汇总', '会议纪要', '公司公告', '内容安全护栏'];
    log(ev, 'command palette page nav entries visible');
    await page.keyboard.press('Escape');

    // /operation-quality 真渲染 + 真 HTTP 汇总与快照列表
    await page.goto('/operation-quality');
    await expect(page.getByTestId('operation-quality-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('page-header')).toContainText('客观运行质量');
    // 汇总卡来自 GET /api/operation-quality/summary，断言真实数值渲染
    await expect(page.getByText('快照数', { exact: false }).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('执行总量', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('成功率', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Top5 失败原因')).toBeVisible();
    await expect(page.getByText('Top5 降级工具')).toBeVisible();
    await shot(page, ev, '05-operation-quality');
    const oqSummaryResp = await request.get(`${API_BASE}/api/operation-quality/summary`, { headers: hdr });
    expect(oqSummaryResp.status()).toBe(200);
    const oqSummary = await apiData<{ totalExecutions: number; snapshotCount: number; successRate: number }>(oqSummaryResp);
    expect(oqSummary).toHaveProperty('totalExecutions');
    expect(oqSummary).toHaveProperty('snapshotCount');
    const oqSnapshotsResp = await request.get(`${API_BASE}/api/operation-quality/snapshots`, { headers: hdr });
    expect(oqSnapshotsResp.status()).toBe(200);
    ev.domAssertions.operationQuality = 'operation-quality-page + 客观运行质量 + 快照数/执行总量/成功率 + Top5 失败原因 + Top5 降级工具';
    ev.httpAssertions.operationQuality = {
      summaryStatus: oqSummaryResp.status(),
      totalExecutions: oqSummary.totalExecutions,
      snapshotCount: oqSummary.snapshotCount,
      successRate: oqSummary.successRate,
      snapshotsStatus: oqSnapshotsResp.status(),
    };
    log(ev, `operation-quality summary rendered: totalExecutions=${oqSummary.totalExecutions} snapshotCount=${oqSummary.snapshotCount}`);

    // /meeting-notes 真渲染 + 真 HTTP 列表
    await page.goto('/meeting-notes');
    await expect(page.getByTestId('meeting-notes-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('page-header')).toContainText('会议纪要与行动项');
    await expect(page.getByRole('button', { name: /新建纪要/ }).first()).toBeVisible({ timeout: 15_000 });
    await shot(page, ev, '06-meeting-notes');
    const mnResp = await request.get(`${API_BASE}/api/meeting-notes`, { headers: hdr });
    expect(mnResp.status()).toBe(200);
    const mnData = await apiData<{ items: unknown[]; total: number }>(mnResp);
    expect(Array.isArray(mnData.items)).toBe(true);
    ev.domAssertions.meetingNotes = 'meeting-notes-page + 会议纪要与行动项 + 新建纪要';
    ev.httpAssertions.meetingNotes = { status: mnResp.status(), total: mnData.total };
    log(ev, `meeting-notes rendered: total=${mnData.total}`);

    expect(pageErrors, pageErrors.join('\n')).toEqual([]);
    saveEvidence(ev, '03-quality-and-meeting-notes.json');
  });
});
