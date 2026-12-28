/**
 * R46 Wave 6/7 企业场景页面 · 真栈浏览器路径验收（第 4 级）。
 *
 * CI-SKIP: 第 4 级真栈用例需本机真 PG/Redis + 真 Nest admin-api + Vite dev + Chromium，CI 无该夹具；手工执行见 docs/AGENT_HANDOFF.md。
 * review_by: 2027-01-31 — 复查口径：迁入现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *
 * 真实 Chromium + 真实 admin-web Vite 产物 + 真实 admin-api + 真实 PG/Redis。
 * 只断言真实 DOM 与真实 HTTP 响应；不使用任何传输层 mock / 内存替身。
 *
 * ## 环境缺口处理
 * 未启动 admin-web（5176）或 admin-api（3105）时，用 `test.skip` 显式标注
 * 缺口，而不是静默通过。本机起真服务的方法见任务书 / 交接文档；本 spec
 * 不负责起停服务，避免与既有进程冲突。
 *
 * ## 覆盖路径
 *   1. ADMIN 登录 → /announcements → 新建公告草稿 → 列表可见 → 发布 → 状态变「已发布」；
 *   2. /guardrails → 策略列表可见 → 测试预览输入含 `sk-` 密钥文本 → 命中与脱敏结果；
 *   3. /agent-evals → 新建评测集与用例 → 页面可见数据集与用例；
 *   4. /service-requests 与 /personal-automations 无报错渲染 + 命令面板新入口可见。
 *
 * ## 环境真实性说明（截至 R46）
 * 新装的 admin-api 数据库里 `guardrail_policies` 没有内置策略种子（迁移只建表，
 * 服务层 createPolicy 恒写 builtin=false）。因此用例 2 先断言空库现状并记录
 * 这一产品缺口，再经真实 API 创建一条 `secret` 规则策略来驱动 UI 测试预览的
 * 命中/脱敏路径——不以「内置策略可见」作假绿。
 *
 * ## R48 更新（W10-5 第 4 级复验）
 * `GuardrailsService.onModuleInit` 现已幂等写入两条 `builtin=true` 策略，
 * 用例 6 在全新迁移库上复验种子与页面「内置」标记；用例 5 复验
 * `POST /api/guardrails/evaluate-structured` 的结构化容器前端预览闭环。
 *
 * ## 验收级别（诚实标注）
 *   - 第 4 级：真浏览器 + 真 vite dev 产物 + 真 Nest API + 真 PG/Redis；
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
const WEB_BASE = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:5176';
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD ?? 'admin123';

const SHOT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', 'artifacts', 'verification', 'wave7-browser',
);

const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

interface Evidence {
  runId: string;
  startedAt: string;
  project: string;
  apiBase: string;
  webBase: string;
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
    steps: [],
    httpAssertions: {},
    domAssertions: {},
    gaps: [],
    screenshots: [],
  };
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[wave7-browser] ${msg}`);
}

async function shot(page: Page, ev: Evidence, name: string) {
  mkdirSync(SHOT_DIR, { recursive: true });
  const file = join(SHOT_DIR, `${ev.project}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  ev.screenshots.push(file);
}

function saveEvidence(ev: Evidence, name: string) {
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(join(SHOT_DIR, `${ev.project}-${name.replace(/\.json$/, '')}.json`), JSON.stringify(ev, null, 2));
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

/** antd Drawer 在 antd 5/6 下渲染为 dialog，内部按钮中文之间有空格。 */
function openDrawer(page: Page, title: string): Locator {
  const drawer = page.getByRole('dialog', { name: title });
  return drawer;
}

/** 忽略 antd 中文按钮自动插入的字间空格（如「保 存」）。 */
function buttonByName(scope: Locator, name: string): Locator {
  return scope.getByRole('button', { name: new RegExp(name.split('').join('\\s*')) });
}

/** 找到包含指定文字的最近一行 antd Table 行。 */
function tableRowWithText(page: Page, scoped: Locator, text: string): Locator {
  return scoped.locator('tbody tr.ant-table-row').filter({ hasText: text }).first();
}

test.describe('R46 Wave 6/7 企业场景页面真栈浏览器验收', () => {
  test.setTimeout(120_000);

  test('1. ADMIN 登录 → /announcements 新建草稿 → 列表可见 → 发布 → 已发布', async ({ page, request }, testInfo) => {
    const health = await requireRealStack(request);
    const ev = makeEvidence(testInfo.project.name);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));
    await page.addInitScript(() => localStorage.setItem('autoflow-lang', 'zh'));

    const title = `R46 真机公告 ${RUN_ID}`;
    const content = '本公告由第 4 级真浏览器验收创建，验证草稿→发布全链路。';
    const category = 'R46-E2E';

    const token = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
    const hdr = authHeader(token);
    log(ev, `admin login via ${health}`);

    await browserLogin(page, ADMIN_USER, ADMIN_PASS);
    await page.goto('/announcements');
    await expect(page.getByTestId('announcements-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('page-header')).toContainText('公司公告');
    ev.domAssertions.mounted = 'announcements-page + 公司公告';

    // 打开「查看全部（含草稿/归档）」与「新建公告」抽屉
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

    // 断言真实 DOM：列表出现该草稿，状态「草稿」
    const table = page.getByTestId('announcements-page').locator('.ant-table');
    const row = tableRowWithText(page, table, title);
    await expect(row, '新建公告草稿必须在列表可见').toBeVisible({ timeout: 15_000 });
    await expect(row).toContainText('草稿');
    await expect(row).toContainText(category);
    await shot(page, ev, '01-announcements-draft');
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

    // 在列表行点击「发布」→ Popconfirm 确认（antd 中文按钮字间带空格：「发 布」）
    await buttonByName(row, '发布').click();
    await page.locator('.ant-popconfirm:visible .ant-btn-primary').click();
    await expect(row, '发布后同一行状态应变为已发布').toContainText('已发布', { timeout: 15_000 });
    await shot(page, ev, '02-announcements-published');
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
    saveEvidence(ev, '01-announcements.json');
  });

  test('2. /guardrails 策略列表 + 测试预览 sk- 密钥命中与脱敏', async ({ page, request }, testInfo) => {
    const health = await requireRealStack(request);
    const ev = makeEvidence(testInfo.project.name);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));
    await page.addInitScript(() => localStorage.setItem('autoflow-lang', 'zh'));

    const token = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
    const hdr = authHeader(token);
    const policyName = `R46 真机密钥脱敏 ${RUN_ID}`;

    // 真实 HTTP 检查安装态：R46 库无内置策略种子，如实记录缺口
    const initialResp = await request.get(`${API_BASE}/api/guardrails/policies`, { headers: hdr });
    expect(initialResp.status(), `GET /api/guardrails/policies via ${health}`).toBe(200);
    const initial = await apiData<{ items: Array<{ id: string; name: string; builtin: boolean }>; total: number }>(initialResp);
    ev.httpAssertions.initialPolicies = { total: initial.total, builtinCount: initial.items.filter((p) => p.builtin).length };
    if (initial.total === 0) {
      ev.gaps.push('真实空库中 guardrail_policies 无策略种子（迁移只建表、createPolicy 恒写 builtin=false）；本用例经真实 API 创建一条 secret 策略以驱动 UI 预览命中/脱敏路径，未断言「内置策略」标签。');
      log(ev, 'gap: no guardrail policies seeded in fresh DB');
    }

    // 经真实 API 创建一条启用中的 secret 脱敏策略（驱动 UI 预览）
    const createResp = await request.post(`${API_BASE}/api/guardrails/policies`, {
      headers: hdr,
      data: {
        name: policyName,
        direction: 'both',
        action: 'redact',
        enabled: true,
        priority: 10,
        rules: [{ type: 'secret', label: 'secret:sk' }],
      },
    });
    expect(createResp.status(), `POST /api/guardrails/policies: ${await createResp.text().catch(() => '')}`).toBe(201);
    const created = await apiData<{ id: string; name: string; action: string }>(createResp);
    ev.httpAssertions.policyCreated = created;
    log(ev, `secret redact policy created: ${created.id}`);

    await browserLogin(page, ADMIN_USER, ADMIN_PASS);
    await page.goto('/guardrails');
    await expect(page.getByTestId('guardrails-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('page-header')).toContainText('内容安全护栏');
    await expect(page.getByRole('tab', { name: '策略管理' })).toBeVisible();
    // 页面「内置」标签仅在 builtin=true 的行渲染（GuardrailsPanel.tsx:145）。
    // 若当前库同时存在已修复的内置策略种子，则严格断言「内置」标记；
    // 否则如实记录 R46 缺口，不以「内置策略可见」作假绿。
    const policiesTable = page.locator('.ant-table');
    const embeddedTagCount = await policiesTable.locator('tbody .ant-tag').filter({ hasText: /^内置$/ }).count();
    ev.domAssertions.builtinTagCount = embeddedTagCount;
    if (initial.items.some((p) => p.builtin)) {
      expect(embeddedTagCount, '存在 builtin=true 策略时页面必须渲染「内置」标签').toBeGreaterThanOrEqual(2);
    } else {
      ev.gaps.push('策略列表未见「内置」标签：当前 admin-api 安装态无 builtin=true 策略种子（迁移只建表，createPolicy 恒写 builtin=false）；本用例经真实 API 创建 secret 策略驱动 UI 预览命中/脱敏路径，未假绿「内置策略可见」。');
      log(ev, 'gap: no builtin policy tag rendered in fresh DB');
    }
    const policyRow = tableRowWithText(page, policiesTable, policyName);
    await expect(policyRow, '策略列表必须可见真实 API 创建的策略').toBeVisible({ timeout: 15_000 });
    await expect(policyRow).toContainText('脱敏');
    await shot(page, ev, '01-guardrails-policies');
    ev.domAssertions.policyRow = { name: policyName, action: '脱敏' };
    log(ev, 'guardrails policy list rendered');

    // 切到「测试预览」，输入含 sk- 密钥文本并点击「开始评估」
    await page.getByRole('tab', { name: '测试预览' }).click();
    const previewPanel = page.getByRole('tabpanel', { name: '测试预览' });
    const secretText = 'api_key=sk-r46BrowserSecret123456';
    await previewPanel.getByRole('textbox', { name: '待检测文本' }).fill(secretText);
    await previewPanel.getByTestId('guardrail-evaluate').click();

    await expect(previewPanel.getByText('结论')).toBeVisible({ timeout: 15_000 });
    await expect(previewPanel.getByText('脱敏', { exact: true }).first()).toBeVisible();
    const outputBox = previewPanel.getByRole('textbox', { name: '输出文本' });
    await expect(outputBox).toHaveValue('api_key=[REDACTED]');
    await expect(previewPanel.getByText('secret:sk', { exact: false }).first()).toBeVisible();
    await shot(page, ev, '02-guardrails-preview-redacted');
    ev.domAssertions.preview = {
      input: secretText,
      output: await outputBox.inputValue(),
      hitRuleVisible: true,
    };
    log(ev, 'preview redacted sk- secret with hit rule visible');

    // 真实 HTTP 回读评估端点（persist=false，不写命中记录）
    const evalResp = await request.post(`${API_BASE}/api/guardrails/evaluate`, {
      headers: hdr,
      data: { text: secretText, direction: 'input', persist: false },
    });
    expect(evalResp.status()).toBe(200);
    const evaluated = await apiData<{ action: string; blocked: boolean; output: string; hits: unknown[] }>(evalResp);
    expect(evaluated.action).toBe('redact');
    expect(evaluated.output).toBe('api_key=[REDACTED]');
    expect(evaluated.hits.length).toBeGreaterThan(0);
    ev.httpAssertions.evaluate = {
      action: evaluated.action,
      output: evaluated.output,
      hits: evaluated.hits.length,
    };

    expect(pageErrors, pageErrors.join('\n')).toEqual([]);
    saveEvidence(ev, '02-guardrails.json');
  });

  test('3. /agent-evals 新建评测集与用例 → 页面可见数据集与用例', async ({ page, request }, testInfo) => {
    const health = await requireRealStack(request);
    const ev = makeEvidence(testInfo.project.name);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));
    await page.addInitScript(() => localStorage.setItem('autoflow-lang', 'zh'));

    const datasetName = `R46 真机评测集 ${RUN_ID}`;
    const caseInput = 'R46 真机用例输入：请输出脱敏后的密钥';
    const token = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
    const hdr = authHeader(token);
    log(ev, `admin login via ${health}`);

    await browserLogin(page, ADMIN_USER, ADMIN_PASS);
    await page.goto('/agent-evals');
    await expect(page.getByTestId('agent-evals-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('page-header')).toContainText('数字员工评测集与回归');

    // 新建评测集抽屉（真实 POST /api/agent-evals/datasets）
    await page.getByRole('button', { name: '新建评测集', exact: true }).click();
    const datasetDrawer = openDrawer(page, '新建评测集');
    await expect(datasetDrawer).toBeVisible({ timeout: 10_000 });
    await datasetDrawer.getByRole('textbox', { name: '评测集名称' }).fill(datasetName);
    await datasetDrawer.getByRole('textbox', { name: '说明' }).fill('第 4 级真浏览器验收数据集');
    await datasetDrawer.getByTestId('agent-evals-dataset-save').click();
    await expect(datasetDrawer).toBeHidden({ timeout: 15_000 });

    const table = page.locator('.ant-table');
    const datasetRow = tableRowWithText(page, table, datasetName);
    await expect(datasetRow, '新建评测集必须出现在列表').toBeVisible({ timeout: 15_000 });
    await expect(datasetRow).toContainText('团队');
    await shot(page, ev, '01-agent-evals-dataset');
    ev.domAssertions.datasetRow = { name: datasetName, scope: '团队' };

    // 真实 HTTP 回读数据集
    const dsResp = await request.get(`${API_BASE}/api/agent-evals/datasets`, {
      headers: hdr,
      params: { pageSize: 100 },
    });
    expect(dsResp.status()).toBe(200);
    const dsData = await apiData<{ items: Array<{ id: string; name: string; caseCount: number }> }>(dsResp);
    const dataset = dsData.items.find((d) => d.name === datasetName);
    expect(dataset, 'POST /api/agent-evals/datasets 必须落库').toBeTruthy();
    expect(dataset!.caseCount).toBe(0);
    ev.httpAssertions.dataset = { id: dataset!.id, name: dataset!.name, caseCount: dataset!.caseCount };
    log(ev, `dataset created via UI and read back: ${dataset!.id}`);

    // 点数据集名 → 详情面板 → 新建用例（真实 POST /api/agent-evals/datasets/:id/cases）
    await expect(page.getByTestId('agent-evals-dataset-detail')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: '新建用例' }).click();
    const caseDrawer = openDrawer(page, '新建评测用例');
    await expect(caseDrawer).toBeVisible({ timeout: 10_000 });
    await caseDrawer.getByRole('textbox', { name: '用例输入' }).fill(caseInput);
    await caseDrawer.getByTestId('agent-evals-case-save').click();
    await expect(caseDrawer).toBeHidden({ timeout: 15_000 });

    const detail = page.getByTestId('agent-evals-dataset-detail');
    await expect(detail.locator('tbody tr.ant-table-row').filter({ hasText: caseInput }).first(),
      '新建用例必须出现在评测用例表').toBeVisible({ timeout: 15_000 });
    await expect(detail).toContainText('共 1 条用例');
    await shot(page, ev, '02-agent-evals-case');
    ev.domAssertions.caseRow = { input: caseInput, countText: '共 1 条用例' };

    // 真实 HTTP 回读用例
    const casesResp = await request.get(`${API_BASE}/api/agent-evals/datasets/${dataset!.id}/cases`, { headers: hdr });
    expect(casesResp.status()).toBe(200);
    const casesData = await apiData<{ items: Array<{ id: string; input: string; orderIndex: number }> }>(casesResp);
    expect(casesData.items.some((c) => c.input === caseInput), 'POST cases 必须落库').toBeTruthy();
    ev.httpAssertions.cases = casesData.items.map((c) => ({ id: c.id, input: c.input, orderIndex: c.orderIndex }));
    log(ev, `case created via UI and read back: ${ev.httpAssertions.cases}`);

    expect(pageErrors, pageErrors.join('\n')).toEqual([]);
    saveEvidence(ev, '03-agent-evals.json');
  });

  test('4. /service-requests 与 /personal-automations 无报错渲染 + 命令面板入口', async ({ page, request }, testInfo) => {
    const health = await requireRealStack(request);
    const ev = makeEvidence(testInfo.project.name);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));
    await page.addInitScript(() => localStorage.setItem('autoflow-lang', 'zh'));

    const token = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
    const hdr = authHeader(token);
    log(ev, `admin login via ${health}`);

    await browserLogin(page, ADMIN_USER, ADMIN_PASS);

    // 命令面板入口（导航侧栏共享 route-registry）
    await page.getByRole('button', { name: '全局搜索' }).click();
    const palette = page.getByRole('combobox', { name: '搜索页面、任务、执行记录、执行器、应用' });
    await expect(palette).toBeVisible({ timeout: 10_000 });
    const navGroup = page.getByRole('group', { name: '管理页面' });
    await expect(navGroup).toBeVisible();
    for (const label of ['服务台申请', '个人自动化', '公司公告', '内容安全护栏', '员工评测集']) {
      await expect(navGroup.getByRole('option').filter({ hasText: label }).first(),
        `命令面板必须含入口 ${label}`).toBeVisible();
    }
    await shot(page, ev, '01-command-palette-entries');
    ev.domAssertions.paletteEntries = ['服务台申请', '个人自动化', '公司公告', '内容安全护栏', '员工评测集'];
    log(ev, 'command palette page nav entries visible');
    await page.keyboard.press('Escape');

    // /service-requests 真渲染 + 真 HTTP 列表
    await page.goto('/service-requests');
    await expect(page.getByTestId('service-requests-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('page-header')).toContainText('服务台申请');
    await shot(page, ev, '02-service-requests');
    const srResp = await request.get(`${API_BASE}/api/service-requests`, { headers: hdr });
    expect(srResp.status()).toBe(200);
    ev.domAssertions.serviceRequests = 'service-requests-page + 服务台申请';
    ev.httpAssertions.serviceRequests = srResp.status();

    // /personal-automations 真渲染 + 真 HTTP 列表
    await page.goto('/personal-automations');
    await expect(page.getByTestId('personal-automations-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('page-header')).toContainText('个人自动化');
    await shot(page, ev, '03-personal-automations');
    const paResp = await request.get(`${API_BASE}/api/personal-automations`, { headers: hdr });
    expect(paResp.status()).toBe(200);
    ev.domAssertions.personalAutomations = 'personal-automations-page + 个人自动化';
    ev.httpAssertions.personalAutomations = paResp.status();

    expect(pageErrors, pageErrors.join('\n')).toEqual([]);
    saveEvidence(ev, '04-navigation.json');
  });

  test('5. /guardrails 结构化容器模式 → POST /evaluate-structured 200 → DOM 脱敏结论与路径', async ({ page, request }, testInfo) => {
    const health = await requireRealStack(request);
    const ev = makeEvidence(testInfo.project.name);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));
    await page.addInitScript(() => localStorage.setItem('autoflow-lang', 'zh'));

    const token = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
    const hdr = authHeader(token);
    log(ev, `admin login via ${health}`);

    await browserLogin(page, ADMIN_USER, ADMIN_PASS);
    await page.goto('/guardrails');
    await expect(page.getByTestId('guardrails-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('page-header')).toContainText('内容安全护栏');

    // 切到「测试预览」→「结构化容器」模式
    await page.getByRole('tab', { name: '测试预览' }).click();
    const previewPanel = page.getByRole('tabpanel', { name: '测试预览' });
    await previewPanel.getByTestId('guardrail-preview-mode').getByText('结构化容器', { exact: true }).click();
    await expect(previewPanel.getByText('容器类型')).toBeVisible({ timeout: 10_000 });

    // 使用默认 JSON（含 API_KEY: sk-live-... / Authorization / DB_URL: postgres://u:pass@host/db），
    // 并修改非敏感 NOTE 字段以证明 UI 输入确实进入真实请求体。
    const recordBox = previewPanel.getByRole('textbox', { name: '容器 JSON' });
    const defaultJson = await recordBox.inputValue();
    expect(defaultJson).toContain('sk-live-');
    expect(defaultJson).toContain('postgres://u:pass@host:5432/db');
    const customNote = `R48 真机结构化预览 ${RUN_ID}`;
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
    await shot(page, ev, '05-guardrails-structured-preview');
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
    saveEvidence(ev, '05-guardrails-structured.json');
  });

  test('6. 全新迁移库护栏内置策略种子：GET /policies builtin=true + 页面「内置」标记', async ({ page, request }, testInfo) => {
    const health = await requireRealStack(request);
    const ev = makeEvidence(testInfo.project.name);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));
    await page.addInitScript(() => localStorage.setItem('autoflow-lang', 'zh'));

    const token = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
    const hdr = authHeader(token);
    log(ev, `admin login via ${health}`);

    // 真实 HTTP：全新迁移库启动后 onModuleInit 幂等写入两条内置策略
    const policiesResp = await request.get(`${API_BASE}/api/guardrails/policies`, { headers: hdr });
    expect(policiesResp.status()).toBe(200);
    const policies = await apiData<{
      items: Array<{ id: string; name: string; builtin: boolean; action: string; enabled: boolean; priority: number }>;
      total: number;
    }>(policiesResp);
    const builtins = policies.items.filter((p) => p.builtin);
    expect(builtins.length, '全新迁移库必须存在 builtin=true 的内置策略').toBeGreaterThanOrEqual(2);
    for (const name of ['内置：密钥与凭据脱敏', '内置：个人敏感信息脱敏']) {
      const found = builtins.find((p) => p.name === name);
      expect(found, `内置策略 ${name} 必须存在`).toBeTruthy();
      expect(found!.action).toBe('redact');
      expect(found!.enabled).toBe(true);
    }
    ev.httpAssertions.builtinPolicies = {
      total: policies.total,
      builtinCount: builtins.length,
      items: builtins.map((p) => ({ id: p.id, name: p.name, action: p.action, priority: p.priority })),
    };
    log(ev, `GET /api/guardrails/policies builtin=${builtins.length} (${builtins.map((p) => p.name).join('; ')})`);

    // 真实 DOM：策略列表可见「内置」标记与内置策略名
    await browserLogin(page, ADMIN_USER, ADMIN_PASS);
    await page.goto('/guardrails');
    await expect(page.getByTestId('guardrails-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('page-header')).toContainText('内容安全护栏');
    const policiesTable = page.locator('.ant-table');
    const builtinTags = policiesTable.locator('tbody .ant-tag').filter({ hasText: /^内置$/ });
    await expect(builtinTags.first(), '策略列表必须渲染「内置」标记').toBeVisible({ timeout: 15_000 });
    expect(await builtinTags.count(), '至少两条内置策略行应带「内置」标记').toBeGreaterThanOrEqual(2);
    for (const name of ['内置：密钥与凭据脱敏', '内置：个人敏感信息脱敏']) {
      const row = tableRowWithText(page, policiesTable, name);
      await expect(row, `策略列表必须可见 ${name}`).toBeVisible({ timeout: 15_000 });
      await expect(row).toContainText('内置');
      await expect(row).toContainText('脱敏');
    }
    await shot(page, ev, '06-guardrails-builtin-seed');
    ev.domAssertions.builtinSeed = {
      builtinTagCount: await builtinTags.count(),
      names: ['内置：密钥与凭据脱敏', '内置：个人敏感信息脱敏'],
    };
    log(ev, 'guardrails policy list renders builtin tags and builtin policy names');

    expect(pageErrors, pageErrors.join('\n')).toEqual([]);
    saveEvidence(ev, '06-guardrails-builtin-seed.json');
  });
});
