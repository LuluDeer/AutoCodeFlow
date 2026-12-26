/**
 * ALLOW: Wave16 页面真栈 e2e 用例共用一个桩与接线夹具，拆分需先抽公共 harness，属独立测试重构。
 * R53 / Wave 16（W17-11）Wave 16 新页面 · 第 4 级浏览器真栈验收。
 *
 * CI-SKIP: 第 4 级真栈用例需本机真 PG/Redis + 真 Nest admin-api + 真 admin-web 静态构建 + Chromium，CI 无该夹具；手工执行见 scripts/verify-w17-browser.sh。
 * review_by: 2027-01-31 — 复查口径：迁入现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *
 * 真实 Chromium + 真实 admin-web 静态构建（vite preview）+ 真实 admin-api + 真实 PG/Redis。
 * 只断言真实 DOM、真实 HTTP 响应与真实 DB 行；不使用任何传输层 mock / 内存替身。
 *
 * ## 覆盖（6 个优先页面）
 *   1. /data-retention：保留策略表（编辑→PUT→列表变化）→ 法律保留新建/解除 → dry-run 扫描结果
 *   2. /cost-attribution：汇总卡数值与 HTTP 一致 → groupBy 切换 → CSV 导出触发
 *   3. /scim：令牌创建一次性明文展示 → 列表脱敏（无明文/无 hash）→ 吊销
 *   4. /kb-shares：创建分享 → 公开访问预览 → 撤销后 410 提示
 *   5. /incident-postmortems：新建/发布 → 行动项增改 → 非 ADMIN 只见 published
 *   6. /executor-network-policies：全局策略保存 → 执行器覆写 → 生效预览
 *
 * ## 环境与种子
 * 默认读 ACF_API_BASE=http://127.0.0.1:3105 / PLAYWRIGHT_BASE_URL=http://127.0.0.1:5176。
 * 真栈由 scripts/verify-w17-browser.sh 一次性编排：建专属库 autoflow_w17_browser → 286 迁移 →
 * 构建 admin-api / admin-web → 起 Nest（3105）+ vite preview（5176）→ Playwright。
 * 成本分摊无写 API：脚本经 psql 播 model_prices / api_keys / llm_gateway_call_logs 真行；
 * data-retention 播一条 400 天前的 audit_logs 行让 dry-run 有可计量的 skippedByHold。
 * 未设 W17_PG_CONTAINER 时 DB 断言记 gap（不阻塞），HTTP/DOM 断言仍必须全绿。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
const WEB_BASE = (process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:5176').replace(/\/$/, '');
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD ?? 'admin123';

const SHOT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', 'artifacts', 'verification', 'wave17-browser',
);
const SUITE_RUN_ID = process.env.W17_SUITE_RUN_ID ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const PG_CONTAINER = process.env.W17_PG_CONTAINER ?? '';
const PG_DB = process.env.W17_DB_NAME ?? '';
const PG_USER = process.env.W17_PG_USER ?? '';
const PG_PASSWORD = process.env.W17_PG_PASSWORD ?? '';

type EvStatus = 'running' | 'passed' | 'failed' | 'skipped';

interface AssertionPoint {
  id: string;
  status: 'PASS' | 'FAIL';
  detail?: string;
}

interface Evidence {
  suiteRunId: string;
  caseId: string;
  route: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  status: EvStatus;
  project: string;
  apiBase: string;
  webBase: string;
  steps: string[];
  httpAssertions: Record<string, unknown>;
  domAssertions: Record<string, unknown>;
  dbAssertions: Record<string, unknown>;
  assertionPoints: AssertionPoint[];
  gaps: string[];
  screenshots: string[];
  failureMessage?: string;
}

const evidenceByTestId = new Map<string, Evidence>();

function makeEvidence(caseId: string, route: string, testInfo: TestInfo): Evidence {
  const ev: Evidence = {
    suiteRunId: SUITE_RUN_ID,
    caseId,
    route,
    startedAt: new Date().toISOString(),
    status: 'running',
    project: testInfo.project.name,
    apiBase: API_BASE,
    webBase: WEB_BASE,
    steps: [],
    httpAssertions: {},
    domAssertions: {},
    dbAssertions: {},
    assertionPoints: [],
    gaps: [],
    screenshots: [],
  };
  evidenceByTestId.set(testInfo.testId, ev);
  return ev;
}


function point(ev: Evidence, id: string, detail = ''): void {
  ev.assertionPoints.push({ id, status: 'PASS', detail });
}

function failPoint(ev: Evidence, id: string, detail: string): void {
  ev.assertionPoints.push({ id, status: 'FAIL', detail });
  ev.gaps.push(`DEFECT: ${id}: ${detail}`);
}

function evidenceFile(ev: Evidence, label: string): string {
  return join(SHOT_DIR, `${ev.caseId}-${SUITE_RUN_ID}-${label}`);
}

async function shot(page: Page, ev: Evidence, name: string) {
  mkdirSync(SHOT_DIR, { recursive: true });
  const file = `${evidenceFile(ev, name)}.png`;
  await page.screenshot({ path: file, fullPage: true });
  ev.screenshots.push(file);
}

function saveEvidence(ev: Evidence, label = 'evidence') {
  ev.finishedAt = new Date().toISOString();
  ev.durationMs = Date.parse(ev.finishedAt) - Date.parse(ev.startedAt);
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(`${evidenceFile(ev, label)}.json`, JSON.stringify(ev, null, 2));
}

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
  const spaOk = await probe(`${WEB_BASE}/data-retention`);
  test.skip(
    !apiOk || !webOk || !spaOk,
    `第 4 级环境缺口：admin-api(${API_BASE}/api/health)=${apiOk ? 'UP' : 'DOWN'}, admin-web(${WEB_BASE})=${webOk ? 'UP' : 'DOWN'}, SPA(${WEB_BASE}/data-retention)=${spaOk ? 'UP' : 'DOWN'}；请先跑 scripts/verify-w17-browser.sh。`,
  );
  return `${API_BASE}/api/health`;
}

function authHeader(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function apiData<T = unknown>(resp: { json: () => Promise<unknown> }): Promise<T> {
  const body = (await resp.json().catch(() => ({}))) as { data?: unknown } & Record<string, unknown>;
  return (body?.data ?? body) as T;
}

async function apiLogin(request: APIRequestContext, username = ADMIN_USER, password = ADMIN_PASS) {
  const resp = await request.post(`${API_BASE}/api/auth/login`, { data: { username, password } });
  expect(resp.status(), `POST /api/auth/login status=${resp.status()}`).toBeLessThan(300);
  const body = (await resp.json()) as { data?: { accessToken?: string; refreshToken?: string } };
  const token = body.data?.accessToken ?? (body as Record<string, unknown>).accessToken as string | undefined;
  expect(token, 'login must return accessToken').toBeTruthy();
  return { token: token as string, refreshToken: body.data?.refreshToken ?? null, status: resp.status() };
}

async function injectBrowserSession(page: Page, token: string, refreshToken: string | null): Promise<void> {
  await page.addInitScript(
    ({ accessToken, rt }) => {
      window.localStorage.setItem('autoflow-lang', 'zh');
      window.localStorage.removeItem('i18nextLng');
      window.localStorage.setItem(
        'autoflow-auth',
        JSON.stringify({ state: { token: accessToken, refreshToken: rt, user: null }, version: 0 }),
      );
    },
    { accessToken: token, rt: refreshToken },
  );
}

function buttonByName(scope: Locator, name: string): Locator {
  return scope.getByRole('button', { name: new RegExp(name.split('').join('\\s*')) });
}

function sqlLit(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

function hasPg(): boolean {
  return Boolean(PG_CONTAINER && PG_DB && PG_USER);
}

function pgQuery(sql: string): string {
  if (!hasPg()) return '';
  const out = execFileSync(
    'docker',
    ['exec', '-e', `PGPASSWORD=${PG_PASSWORD}`, PG_CONTAINER, 'psql', '-h', '127.0.0.1', '-U', PG_USER, '-d', PG_DB, '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', sql],
    { encoding: 'utf8', timeout: 20_000 },
  );
  return out.trim();
}

function formatMicroUsd(microUsd: string | null | undefined): string {
  if (!microUsd || !/^-?\d+$/.test(microUsd)) return '$0';
  const value = BigInt(microUsd);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / 1_000_000n;
  const frac = String(abs % 1_000_000n).padStart(6, '0').replace(/0+$/, '');
  const formattedWhole = whole.toLocaleString('en-US');
  return `${negative ? '-' : ''}$${formattedWhole}${frac ? `.${frac}` : ''}`;
}

function formatCoverage(ratio: number): string {
  const safe = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  return `${(safe * 100).toFixed(1)}%`;
}

async function chooseSelectOption(page: Page, select: Locator, optionText: string | RegExp): Promise<void> {
  await select.click();
  const opt = page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: optionText }).last();
  await expect(opt, `select option ${String(optionText)} must be visible`).toBeVisible({ timeout: 5000 });
  await opt.click();
}

test.describe('Wave 16 新页面真栈浏览器验收（W17-11 · 第 4 级）', () => {
  test.setTimeout(Number(process.env.W17_TEST_TIMEOUT_MS ?? 180_000));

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

  test('1. /data-retention：保留策略编辑 → 法律保留新建/解除 → dry-run 扫描结果', async ({ page, request }, testInfo) => {
    const ev = makeEvidence('data-retention', '/data-retention', testInfo);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));
    const health = await requireRealStack(request);
    ev.httpAssertions.realStackProbe = { url: health, ok: true };
    try {
      const login = await apiLogin(request);
      ev.httpAssertions.adminLogin = { status: login.status, hasAccessToken: true };

      // Seed 一条保留策略（页面无新建入口，只有编辑），再经 UI 改 retentionDays。
      const seedResp = await request.put(`${API_BASE}/api/retention/policies/audit_logs`, {
        headers: authHeader(login.token),
        data: { retentionDays: 30, enabled: true },
      });
      expect(seedResp.status(), await seedResp.text()).toBe(200);
      const seeded = await apiData<{ retentionDays: number; enabled: boolean }>(seedResp);
      ev.httpAssertions.seedPolicy = { dataClass: 'audit_logs', retentionDays: seeded.retentionDays, enabled: seeded.enabled };

      // 播一条 400 天前的 audit_logs 行：dry-run 才能计量 skippedByHold。
      if (hasPg()) {
        const adminId = Number(pgQuery(`SELECT id FROM users WHERE username=${sqlLit(ADMIN_USER)} LIMIT 1`));
        pgQuery(
          `INSERT INTO audit_logs ("userId", username, action, resource, "resourceId", detail, result, "createdAt") ` +
          `VALUES (${adminId}, 'admin', 'w17.verify.seed', 'w17-verify', 'old-audit-1', '{}'::jsonb, 'success', now() - interval '400 days')`,
        );
        ev.dbAssertions.seededOldAuditLog = true;
      } else {
        ev.gaps.push('未设 W17_PG_CONTAINER：跳过旧 audit_logs 种子与 DB 断言（HTTP/DOM 仍全量）。');
      }

      await injectBrowserSession(page, login.token, login.refreshToken);
      await page.goto(`${WEB_BASE}/data-retention`);
      await expect(page.getByTestId('data-retention-page')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText('数据保留与法律保留').first()).toBeVisible({ timeout: 15_000 });
      point(ev, 'data-retention.page-mounted', 'data-retention-page + 页头');

      const policyCard = page.locator('.ant-card').filter({ hasText: '保留策略' }).first();
      const policyRow = policyCard.locator('tbody tr.ant-table-row').filter({ hasText: '审计日志' }).first();
      await expect(policyRow).toBeVisible({ timeout: 15_000 });
      await expect(policyRow).toContainText('30');
      await expect(policyRow).toContainText('已启用');
      ev.domAssertions.policyRow = { text: (await policyRow.innerText()).replace(/\s+/g, ' ').trim() };
      point(ev, 'data-retention.policy-table-row', '审计日志 / 30 / 已启用');

      // UI 编辑：编辑 → retention-days-audit_logs = 45 → 保存 → PUT 200 → 列表变 45。
      await buttonByName(policyRow, '编辑').click();
      const daysHost = policyRow.getByTestId('retention-days-audit_logs');
      const daysInput = (await daysHost.evaluate((el) => el.tagName === 'INPUT')) ? daysHost : daysHost.locator('input').first();
      await daysInput.fill('45');
      const putPromise = page.waitForResponse(
        (r) => r.url().includes('/api/retention/policies/audit_logs') && r.request().method() === 'PUT',
        { timeout: 15_000 },
      );
      await buttonByName(policyRow, '保存').click();
      const putResp = await putPromise;
      expect(putResp.status(), await putResp.text().catch(() => '')).toBe(200);
      await expect(policyRow).toContainText('45', { timeout: 15_000 });

      const policiesResp = await request.get(`${API_BASE}/api/retention/policies`, { headers: authHeader(login.token) });
      const policies = await apiData<Array<{ dataClass: string; retentionDays: number; enabled: boolean }>>(policiesResp);
      const savedPolicy = policies.find((p) => p.dataClass === 'audit_logs');
      expect(savedPolicy?.retentionDays).toBe(45);
      ev.httpAssertions.policyAfterEdit = savedPolicy;
      ev.domAssertions.policyAfterEdit = { retentionDays: 45, rowText: (await policyRow.innerText()).replace(/\s+/g, ' ').trim() };
      point(ev, 'data-retention.policy-edit-put-45', 'PUT 200 + GET retentionDays=45 + DOM 45');
      await shot(page, ev, '01-data-retention-policy-edit');

      // 法律保留：表单新建（data_class → audit_logs）。
      const holdsCard = page.locator('.ant-card').filter({ hasText: '法律保留' }).first();
      const holdForm = holdsCard.locator('form').first();
      await chooseSelectOption(page, holdForm.locator('.ant-select').first(), '数据类（整类冻结）');
      const holdReason = `W17 法律保留 ${SUITE_RUN_ID}`;
      await holdForm.getByPlaceholder('主体标识').fill('audit_logs');
      await holdForm.getByPlaceholder('保全事由').fill(holdReason);
      const holdRespPromise = page.waitForResponse(
        (r) => r.url().endsWith('/api/retention/holds') && r.request().method() === 'POST',
        { timeout: 15_000 },
      );
      await buttonByName(holdForm, '创建保留单').click();
      const holdResp = await holdRespPromise;
      expect(holdResp.status()).toBe(201);
      const hold = await apiData<{ id: string; subjectType: string; subjectId: string; reason: string; status: string }>(holdResp);
      expect(hold.status).toBe('active');
      ev.httpAssertions.holdCreated = hold;
      const holdRow = holdsCard.locator('tbody tr.ant-table-row').filter({ hasText: holdReason }).first();
      await expect(holdRow).toBeVisible({ timeout: 15_000 });
      await expect(holdRow).toContainText('生效中');
      await expect(holdRow).toContainText('数据类（整类冻结）');
      await expect(page.getByTestId(`legal-hold-release-${hold.id}`)).toBeVisible();
      ev.domAssertions.holdRow = { text: (await holdRow.innerText()).replace(/\s+/g, ' ').trim() };
      point(ev, 'data-retention.legal-hold-created', 'POST 201 + 生效中 + release 按钮');
      await shot(page, ev, '02-data-retention-legal-hold-active');

      // dry-run 扫描：默认勾选 → 执行 → 结果与 HTTP 响应一致。
      const sweepCard = page.locator('.ant-card').filter({ hasText: '立即扫描' }).first();
      await expect(sweepCard.getByTestId('retention-sweep-dry-run')).toBeChecked();
      const sweepPromise = page.waitForResponse(
        (r) => r.url().endsWith('/api/retention/sweep') && r.request().method() === 'POST',
        { timeout: 20_000 },
      );
      await buttonByName(sweepCard, '执行扫描').click();
      const sweepResp = await sweepPromise;
      expect(sweepResp.status()).toBe(200);
      expect(sweepResp.request().postDataJSON()).toEqual({ dryRun: true });
      const sweep = await apiData<{
        dryRun: boolean; totalDeleted: number; totalSkippedByHold: number;
        results: Array<{ dataClass: string; deleted: number; skippedByHold: number; cutoff: string | null }>;
      }>(sweepResp);
      expect(sweep.dryRun).toBe(true);
      const auditResult = sweep.results.find((r) => r.dataClass === 'audit_logs');
      expect(auditResult, 'sweep result must contain audit_logs').toBeTruthy();
      expect(auditResult!.skippedByHold).toBeGreaterThanOrEqual(1);
      ev.httpAssertions.sweepDryRun = {
        dryRun: sweep.dryRun, totalDeleted: sweep.totalDeleted, totalSkippedByHold: sweep.totalSkippedByHold,
        auditResult,
      };
      await expect(sweepCard.locator('.ant-statistic').filter({ hasText: '合计删除' }).first()).toContainText(String(sweep.totalDeleted));
      await expect(sweepCard.locator('.ant-statistic').filter({ hasText: '合计保全跳过' }).first()).toContainText(String(sweep.totalSkippedByHold));
      const sweepRow = sweepCard.locator('tbody tr.ant-table-row').filter({ hasText: '审计日志' }).first();
      await expect(sweepRow).toBeVisible({ timeout: 15_000 });
      const sweepCells = await sweepRow.locator('td').allInnerTexts();
      expect(sweepCells[1].trim()).toBe(String(auditResult!.deleted));
      expect(sweepCells[2].trim()).toBe(String(auditResult!.skippedByHold));
      ev.domAssertions.sweepDryRun = { stats: sweepCard.locator('.ant-statistic').allInnerTexts ? await sweepCard.locator('.ant-statistic').allInnerTexts() : [], row: sweepCells.map((s) => s.trim()) };
      point(ev, 'data-retention.sweep-dry-run', `dryRun=true totalDeleted=${sweep.totalDeleted} totalSkippedByHold=${sweep.totalSkippedByHold} DOM=HTTP`);
      await shot(page, ev, '03-data-retention-sweep-dryrun');

      // 解除法律保留 → 已解除 + releasedAt 非空。
      const releasePromise = page.waitForResponse(
        (r) => r.url().includes(`/api/retention/holds/${hold.id}/release`) && r.request().method() === 'POST',
        { timeout: 15_000 },
      );
      await page.getByTestId(`legal-hold-release-${hold.id}`).click();
      const releaseResp = await releasePromise;
      expect(releaseResp.status()).toBe(200);
      const released = await apiData<{ status: string; releasedAt: string | null }>(releaseResp);
      expect(released.status).toBe('released');
      expect(released.releasedAt).toBeTruthy();
      await expect(page.getByTestId(`legal-hold-release-${hold.id}`)).toHaveCount(0, { timeout: 15_000 });
      await expect(holdsCard.locator('tbody tr.ant-table-row').filter({ hasText: holdReason }).first()).toContainText('已解除');
      const holdsAfter = await apiData<Array<{ id: string; status: string; releasedAt: string | null }>>(
        await request.get(`${API_BASE}/api/retention/holds`, { headers: authHeader(login.token) }),
      );
      const holdAfter = holdsAfter.find((h) => h.id === hold.id);
      expect(holdAfter?.status).toBe('released');
      ev.httpAssertions.holdAfterRelease = holdAfter;
      ev.domAssertions.holdAfterRelease = { status: '已解除' };
      if (hasPg()) {
        const dbHold = pgQuery(`SELECT status || '|' || COALESCE("releasedAt"::text, '') FROM legal_holds WHERE id=${sqlLit(hold.id)}`);
        ev.dbAssertions.legalHoldAfterRelease = dbHold;
        expect(dbHold.startsWith('released|')).toBe(true);
        const dbPolicy = pgQuery(`SELECT "retentionDays" FROM retention_policies WHERE "dataClass"='audit_logs'`);
        ev.dbAssertions.retentionPolicyDays = dbPolicy;
        expect(Number(dbPolicy)).toBe(45);
      }
      point(ev, 'data-retention.legal-hold-released', 'POST 200 + 已解除 + releasedAt 非空');
      await shot(page, ev, '04-data-retention-legal-hold-released');

      expect(pageErrors, pageErrors.join('\n')).toEqual([]);
      ev.domAssertions.pageErrors = [];
      point(ev, 'data-retention.pageerror-empty');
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

  test('2. /cost-attribution：汇总卡与 HTTP 一致 → groupBy 切换 → CSV 导出触发', async ({ page, request }, testInfo) => {
    const ev = makeEvidence('cost-attribution', '/cost-attribution', testInfo);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));
    const health = await requireRealStack(request);
    ev.httpAssertions.realStackProbe = { url: health, ok: true };
    try {
      const login = await apiLogin(request);
      const hdr = authHeader(login.token);

      // 成本分摊没有写 API：直接向专属库的 llm_gateway_call_logs 播真行（走真实聚合）。
      if (hasPg()) {
        const adminId = Number(pgQuery(`SELECT id FROM users WHERE username=${sqlLit(ADMIN_USER)} LIMIT 1`));
        const sfx = String(Date.now()).slice(-8);
        const pname = `W17 成本项目 ${sfx}`;
        pgQuery(`INSERT INTO projects (name) VALUES (${sqlLit(pname)})`);
        const pid = pgQuery(`SELECT id FROM projects WHERE name=${sqlLit(pname)}`);
        pgQuery(`INSERT INTO project_members ("projectId","userId",role) VALUES (${sqlLit(pid)}, ${adminId}, 'owner')`);
        const keyHash = createHash('sha256').update(`w17-cost-${sfx}`).digest('hex');
        pgQuery(`INSERT INTO api_keys ("userId", name, "keyPrefix", "keyHash") VALUES (${adminId}, ${sqlLit('W17 Cost Key ' + sfx)}, 'w17cost', ${sqlLit(keyHash)})`);
        const kid = Number(pgQuery(`SELECT id FROM api_keys WHERE name=${sqlLit('W17 Cost Key ' + sfx)}`));
        pgQuery(`INSERT INTO model_prices (provider, model, "inputMicroUsdPer1k", "outputMicroUsdPer1k") VALUES ('w17', 'w17-cost-model', 1000, 2000) ON CONFLICT (provider, model) DO NOTHING`);
        pgQuery(
          `INSERT INTO llm_gateway_call_logs ("apiKeyId","modelRequested","modelResolved",status,"promptTokens","completionTokens","latencyMs") VALUES ` +
          `(${kid},'w17-cost-model','w17-cost-model','ok',1200,300,10),` +
          `(${kid},'w17-cost-model','w17-cost-model','ok',1200,300,12),` +
          `(${kid},'w17-unknown-model','w17-unknown-model','ok',200,100,20),` +
          `(${kid},'w17-cost-model','w17-cost-model','error',5000,5000,30)`,
        );
        ev.dbAssertions.costSeed = { project: pname, apiKeyId: kid, okCalls: 3, errorCalls: 1 };
        ev.domAssertions.costSeed = { project: pname };
      } else {
        ev.gaps.push('未设 W17_PG_CONTAINER：未播成本分摊种子（汇总断言将按 HTTP 实际值走）。');
      }

      const initialResp = await request.get(`${API_BASE}/api/cost-attribution?groupBy=project&page=1&pageSize=20`, { headers: hdr });
      expect(initialResp.status()).toBe(200);
      const initial = await apiData<{ items: Array<{ key: string; label: string; calls: number; costMicroUsd: string; unpricedCalls: number }>; total: number; page: number; pageSize: number; summary: { totalCostMicroUsd: string; totalCalls: number; unpricedCalls: number; unpricedCoverage: number } }>(initialResp);
      expect(initial.summary.totalCalls).toBeGreaterThan(0);
      ev.httpAssertions.initialSummary = initial.summary;
      ev.httpAssertions.initialItems = initial.items.slice(0, 5);

      await injectBrowserSession(page, login.token, login.refreshToken);
      await page.goto(`${WEB_BASE}/cost-attribution`);
      const root = page.getByTestId('cost-attribution-page');
      await expect(root).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText('成本分摊').first()).toBeVisible();

      const statCard = (label: string) => root.locator('.ant-statistic').filter({ hasText: label }).first();
      await expect(statCard('总成本（USD）')).toContainText(formatMicroUsd(initial.summary.totalCostMicroUsd), { timeout: 15_000 });
      await expect(statCard('成功调用次数')).toContainText(String(initial.summary.totalCalls));
      await expect(statCard('未计价覆盖率')).toContainText(formatCoverage(initial.summary.unpricedCoverage));
      await expect(statCard('未计价覆盖率')).toContainText(`(${initial.summary.unpricedCalls})`);
      ev.domAssertions.summaryCards = {
        totalCost: formatMicroUsd(initial.summary.totalCostMicroUsd),
        totalCalls: String(initial.summary.totalCalls),
        coverage: formatCoverage(initial.summary.unpricedCoverage),
      };
      point(ev, 'cost-attribution.summary-cards-equal-http', JSON.stringify(initial.summary));

      const table = page.getByTestId('cost-attribution-table');
      await expect(table).toBeVisible({ timeout: 15_000 });
      for (const it of initial.items.slice(0, 3)) {
        await expect(table).toContainText(it.label);
        await expect(table).toContainText(formatMicroUsd(it.costMicroUsd));
      }
      await expect(table.locator('tbody tr.ant-table-row')).toHaveCount(initial.items.length);
      ev.domAssertions.initialTableRows = initial.items.length;
      point(ev, 'cost-attribution.table-matches-http', `rows=${initial.items.length}`);
      await shot(page, ev, '01-cost-attribution-project');

      // groupBy 切换：按员工 → 抓真实请求 → DOM 跟上 HTTP items。
      const empRespPromise = page.waitForResponse(
        (r) => r.url().includes('/api/cost-attribution?') && new URL(r.url()).searchParams.get('groupBy') === 'employee',
        { timeout: 15_000 },
      );
      await page.locator('.ant-segmented-item').filter({ hasText: '按员工' }).click();
      const empResp = await empRespPromise;
      expect(empResp.status()).toBe(200);
      const emp = await apiData<typeof initial>(empResp);
      await expect(table).toContainText(ADMIN_USER, { timeout: 15_000 });
      ev.httpAssertions.groupByEmployee = { total: emp.total, summary: emp.summary, first: emp.items[0] };
      ev.domAssertions.groupByEmployee = { adminLabelVisible: true };
      point(ev, 'cost-attribution.groupby-employee-switch', 'HTTP groupBy=employee + DOM admin label');
      await shot(page, ev, '02-cost-attribution-employee');

      const teamRespPromise = page.waitForResponse(
        (r) => r.url().includes('/api/cost-attribution?') && new URL(r.url()).searchParams.get('groupBy') === 'team',
        { timeout: 15_000 },
      );
      await page.locator('.ant-segmented-item').filter({ hasText: '按团队' }).click();
      const teamResp = await teamRespPromise;
      expect(teamResp.status()).toBe(200);
      const team = await apiData<typeof initial>(teamResp);
      ev.httpAssertions.groupByTeam = { total: team.total, summary: team.summary };
      point(ev, 'cost-attribution.groupby-team-switch', `groupBy=team total=${team.total}`);
      await shot(page, ev, '03-cost-attribution-team');

      // CSV 导出：点击「导出 CSV」→ GET /api/cost-attribution/export 200 → CSV 头与下载文件。
      const downloadPromise = page.waitForEvent('download', { timeout: 15_000 }).catch(() => null);
      const exportPromise = page.waitForResponse(
        (r) => r.url().includes('/api/cost-attribution/export') && r.request().method() === 'GET',
        { timeout: 15_000 },
      );
      await page.getByRole('button', { name: /导出\s*CSV/ }).click();
      const exportResp = await exportPromise;
      expect(exportResp.status()).toBe(200);
      const csv = (await exportResp.body()).toString('utf8').replace(/^\uFEFF/, '');
      expect(csv.split('\n')[0]).toContain('key,label,calls,promptTokens,completionTokens,costMicroUsd,pricedCalls,unpricedCalls');
      const directCsvResp = await request.get(`${API_BASE}/api/cost-attribution/export?groupBy=team`, { headers: hdr });
      const directCsvBytes = await directCsvResp.body();
      expect([directCsvBytes[0], directCsvBytes[1], directCsvBytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
      expect(exportResp.headers()['content-type'] ?? '').toContain('text/csv');
      const download = await downloadPromise;
      ev.httpAssertions.csvExport = { status: exportResp.status(), bytes: csv.length, contentType: exportResp.headers()['content-type'] ?? null, firstLine: csv.split('\n')[0].slice(0, 200) };
      ev.domAssertions.csvExport = { downloadSuggestedFilename: download ? download.suggestedFilename() : null };
      if (download) await expect(download.suggestedFilename()).toBe('cost-attribution.csv');
      await expect(page.locator('.ant-message-notice').filter({ hasText: '已导出 CSV' }).first()).toBeVisible({ timeout: 10_000 });
      point(ev, 'cost-attribution.csv-export-triggered', `200 + text/csv + BOM + download=${download ? download.suggestedFilename() : 'none'}`);
      await shot(page, ev, '04-cost-attribution-csv-export');

      expect(pageErrors, pageErrors.join('\n')).toEqual([]);
      ev.domAssertions.pageErrors = [];
      point(ev, 'cost-attribution.pageerror-empty');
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

  test('3. /scim：令牌创建一次性明文展示 → 列表脱敏 → 吊销', async ({ page, request }, testInfo) => {
    const ev = makeEvidence('scim', '/scim', testInfo);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));
    const health = await requireRealStack(request);
    ev.httpAssertions.realStackProbe = { url: health, ok: true };
    try {
      const login = await apiLogin(request);
      await injectBrowserSession(page, login.token, login.refreshToken);
      await page.goto(`${WEB_BASE}/scim`);
      await expect(page.getByTestId('scim-page')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText('SCIM 目录同步').first()).toBeVisible({ timeout: 15_000 });

      const statusResp = await request.get(`${API_BASE}/api/scim/admin/tokens/status`, { headers: authHeader(login.token) });
      expect(statusResp.status()).toBe(200);
      const status = await apiData<{ users: { total: number; active: number; externalBound: number }; groups: { total: number }; tokens: { total: number; enabled: number } }>(statusResp);
      const stat = (label: string) => page.locator('.ant-statistic').filter({ hasText: label }).first();
      await expect(stat('用户总数')).toContainText(String(status.users.total), { timeout: 15_000 });
      await expect(stat('启用用户')).toContainText(String(status.users.active));
      await expect(stat('已绑定外部身份')).toContainText(String(status.users.externalBound));
      await expect(stat('同步组数')).toContainText(String(status.groups.total));
      ev.httpAssertions.status = status;
      point(ev, 'scim.status-stats-equal-http');
      await shot(page, ev, '01-scim-status');

      const tokenName = `W17 SCIM 令牌 ${SUITE_RUN_ID}`;
      await page.getByTestId('scim-token-create').click();
      const createModal = page.locator('.ant-modal:visible').filter({ hasText: '生成 SCIM 令牌' }).first();
      await expect(createModal).toBeVisible({ timeout: 10_000 });
      await createModal.getByTestId('scim-token-name-input').fill(tokenName);
      const createRespPromise = page.waitForResponse(
        (r) => r.url().endsWith('/api/scim/admin/tokens') && r.request().method() === 'POST',
        { timeout: 15_000 },
      );
      await buttonByName(createModal, '确认生成').click();
      const createResp = await createRespPromise;
      expect(createResp.status()).toBe(201);
      const created = await apiData<{ id: string; name: string; prefix: string; token: string; enabled: boolean }>(createResp);
      expect(created.token.length).toBeGreaterThan(20);
      ev.httpAssertions.tokenCreated = { id: created.id, name: created.name, prefix: created.prefix, tokenLength: created.token.length, enabled: created.enabled };

      const secretModal = page.locator('.ant-modal:visible').filter({ hasText: '请立即保存令牌明文' }).first();
      await expect(secretModal).toBeVisible({ timeout: 10_000 });
      const secretBox = secretModal.getByTestId('scim-token-secret');
      await expect(secretBox).toHaveValue(created.token);
      await expect(secretModal).toContainText('仅此一次展示');
      ev.domAssertions.secretModal = { visible: true, valueEqualsCreatedToken: true, warningShown: true };
      point(ev, 'scim.token-one-time-plaintext-display', 'secret modal textarea == create response token');
      await shot(page, ev, '02-scim-token-secret-once');

      await buttonByName(secretModal, '我已保存').click();
      await expect(secretModal).toHaveCount(0, { timeout: 10_000 });

      const row = page.locator('tbody tr.ant-table-row').filter({ hasText: tokenName }).first();
      await expect(row).toBeVisible({ timeout: 15_000 });
      await expect(row).toContainText(created.prefix);
      await expect(row).toContainText('已启用');
      const scimVisibleText = await page.evaluate(() => document.body.innerText);
      expect(scimVisibleText.includes(created.token)).toBe(false);
      ev.domAssertions.listAfterCreate = { rowText: (await row.innerText()).replace(/\s+/g, ' ').trim(), fullTokenAbsent: true };

      const listResp = await request.get(`${API_BASE}/api/scim/admin/tokens`, { headers: authHeader(login.token) });
      const list = await apiData<Array<Record<string, unknown>>>(listResp);
      const listRow = list.find((r) => r.id === created.id);
      expect(listRow).toBeTruthy();
      expect('token' in (listRow as object)).toBe(false);
      expect('tokenHash' in (listRow as object)).toBe(false);
      expect(JSON.stringify(list)).not.toContain(created.token);
      ev.httpAssertions.listMasked = { rowKeys: Object.keys(listRow ?? {}), tokenFieldAbsent: true };

      if (hasPg()) {
        const dbRow = pgQuery(`SELECT "tokenHash" || '|' || prefix || '|' || enabled FROM scim_tokens WHERE id=${sqlLit(created.id)}`);
        const [dbHash, dbPrefix, dbEnabled] = dbRow.split('|');
        expect(dbHash).toBe(createHash('sha256').update(created.token).digest('hex'));
        expect(dbPrefix).toBe(created.prefix);
        expect(dbEnabled).toBe('true');
        ev.dbAssertions.tokenHashMatchesSha256 = true;
        ev.dbAssertions.enabled = true;
      }
      point(ev, 'scim.list-masked', 'list JSON has no token/tokenHash; body has no full token; DB only sha256');
      await shot(page, ev, '03-scim-token-list-masked');

      const revokeRespPromise = page.waitForResponse(
        (r) => r.url().includes(`/api/scim/admin/tokens/${created.id}/revoke`) && r.request().method() === 'POST',
        { timeout: 15_000 },
      );
      await page.getByTestId(`scim-token-revoke-${created.id}`).click();
      await page.locator('.ant-popconfirm:visible .ant-btn-primary').click();
      const revokeResp = await revokeRespPromise;
      expect(revokeResp.status()).toBe(200);
      const revoked = await apiData<{ enabled: boolean }>(revokeResp);
      expect(revoked.enabled).toBe(false);
      await expect(row).toContainText('已吊销', { timeout: 15_000 });
      ev.httpAssertions.tokenRevoked = { enabled: revoked.enabled };
      point(ev, 'scim.token-revoke', 'POST 200 enabled=false + DOM 已吊销');
      await shot(page, ev, '04-scim-token-revoked');

      expect(pageErrors, pageErrors.join('\n')).toEqual([]);
      ev.domAssertions.pageErrors = [];
      point(ev, 'scim.pageerror-empty');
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

  test('4. /kb-shares：创建分享 → 公开访问预览 → 撤销后 410 提示', async ({ page, request }, testInfo) => {
    const ev = makeEvidence('kb-shares', '/kb-shares', testInfo);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));
    const health = await requireRealStack(request);
    ev.httpAssertions.realStackProbe = { url: health, ok: true };
    try {
      const login = await apiLogin(request);
      const hdr = authHeader(login.token);

      const docTitle = `W17 分享文档 ${SUITE_RUN_ID}`;
      const docContent = `W17 分享正文 ${SUITE_RUN_ID}\n第二行内容`;
      const docResp = await request.post(`${API_BASE}/api/kb-docs`, {
        headers: hdr,
        data: { title: docTitle, content: docContent, visibility: 'authenticated' },
      });
      expect(docResp.status(), await docResp.text().catch(() => '')).toBe(201);
      const doc = await apiData<{ id: string }>(docResp);
      expect(doc.id).toBeTruthy();
      ev.httpAssertions.kbDocSeed = { id: doc.id, title: docTitle };

      await injectBrowserSession(page, login.token, login.refreshToken);
      await page.goto(`${WEB_BASE}/kb-shares`);
      await expect(page.getByTestId('kb-shares-page')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText('文档外部分享').first()).toBeVisible();

      await page.getByTestId('kb-share-create-btn').click();
      const createModal = page.locator('.ant-modal:visible').filter({ hasText: '创建文档分享' }).first();
      await expect(createModal).toBeVisible({ timeout: 10_000 });
      await createModal.getByTestId('kb-share-create-doc-id').fill(doc.id);
      const createRespPromise = page.waitForResponse(
        (r) => r.url().endsWith('/api/kb-shares') && r.request().method() === 'POST',
        { timeout: 15_000 },
      );
      await buttonByName(createModal, '确定').click();
      const createResp = await createRespPromise;
      expect(createResp.status()).toBe(201);
      const created = await apiData<{ link: { id: string; status: string; docId: string; ttlDays: number }; token: string; url: string }>(createResp);
      expect(created.token).toMatch(/^[0-9a-f]{64}$/);
      expect(created.url).toContain(created.token);
      ev.httpAssertions.shareCreated = { linkId: created.link.id, status: created.link.status, ttlDays: created.link.ttlDays, tokenLength: created.token.length, urlHasToken: true };

      const createdUrlBox = page.getByTestId('kb-share-created-url');
      await expect(createdUrlBox).toHaveValue(created.url, { timeout: 10_000 });
      await expect(page.getByText('分享链接已创建')).toBeVisible();
      ev.domAssertions.createdResult = { urlEqualsResponse: true, hintShown: true };
      point(ev, 'kb-shares.create-share-response', 'POST 201 + URL input == response.url');
      await shot(page, ev, '01-kb-share-created-url');

      const pubPromise = page.waitForResponse(
        (r) => r.url().includes('/api/kb-shares/public/') && r.request().method() === 'GET',
        { timeout: 15_000 },
      );
      await buttonByName(page.locator('.ant-modal:visible').first(), '预览快照').click();
      const pubResp = await pubPromise;
      expect(pubResp.status()).toBe(200);
      const pub = await apiData<{ title: string; content: string; expiresAt: string }>(pubResp);
      expect(pub.title).toBe(docTitle);
      expect(pub.content).toBe(docContent);
      const snapshot = page.getByTestId('kb-share-preview-snapshot');
      await expect(snapshot).toBeVisible({ timeout: 15_000 });
      await expect(snapshot).toContainText(docTitle);
      await expect(snapshot).toContainText('第二行内容');
      ev.domAssertions.publicPreview = { title: pub.title, contentMatched: true };
      point(ev, 'kb-shares.public-preview', 'GET public 200 + snapshot equals doc snapshot');
      await shot(page, ev, '02-kb-share-public-preview');

      const firstPreviewModal = page.locator('.ant-modal:visible').filter({ hasText: '公开访问预览' }).first();
      await firstPreviewModal.locator('.ant-modal-close').click();
      await expect(firstPreviewModal).toHaveCount(0, { timeout: 10_000 });

      const row = page.locator('tbody tr.ant-table-row').filter({ hasText: docTitle }).first();
      await expect(row).toBeVisible({ timeout: 15_000 });
      await expect(row).toContainText('生效中');
      ev.domAssertions.shareListRow = { text: (await row.innerText()).replace(/\s+/g, ' ').trim() };

      const revokePromise = page.waitForResponse(
        (r) => r.url().includes(`/api/kb-shares/${created.link.id}/revoke`) && r.request().method() === 'POST',
        { timeout: 15_000 },
      );
      await page.getByTestId(`kb-share-revoke-${created.link.id}`).click();
      await page.locator('.ant-popconfirm:visible .ant-btn-primary').click();
      const revokeResp = await revokePromise;
      expect(revokeResp.status()).toBe(200);
      const revoked = await apiData<{ status: string; revokedAt: string | null }>(revokeResp);
      expect(revoked.status).toBe('revoked');
      expect(revoked.revokedAt).toBeTruthy();
      await expect(row).toContainText('已撤销', { timeout: 15_000 });
      ev.httpAssertions.shareRevoked = { status: revoked.status, revokedAt: revoked.revokedAt };
      point(ev, 'kb-shares.revoke', 'POST 200 + revokedAt 非空 + DOM 已撤销');
      await shot(page, ev, '03-kb-share-revoked-list');

      if (hasPg()) {
        const dbRow = pgQuery(`SELECT "tokenHash" || '|' || ("revokedAt" IS NOT NULL)::text FROM kb_share_links WHERE id=${sqlLit(created.link.id)}`);
        const [dbHash, revokedFlag] = dbRow.split('|');
        expect(dbHash).toBe(createHash('sha256').update(created.token).digest('hex'));
        expect(revokedFlag).toBe('true');
        ev.dbAssertions.tokenHashMatchesSha256 = true;
        ev.dbAssertions.revokedAtSet = true;
      }

      // 撤销后的公开读：HTTP 必须 410（契约）。
      const direct410 = await request.get(`${API_BASE}/api/kb-shares/public/${created.token}`);
      expect(direct410.status()).toBe(410);
      ev.httpAssertions.publicAfterRevoke = { status: direct410.status() };

      // UI：打开公开访问预览 → 填 token → 读取快照 → 期望 410 专属提示。
      await page.getByTestId('kb-share-open-preview-btn').click();
      const previewModal = page.locator('.ant-modal:visible').filter({ hasText: '公开访问预览' }).first();
      await expect(previewModal).toBeVisible({ timeout: 10_000 });
      await previewModal.getByTestId('kb-share-preview-input').fill(created.token);
      const resp410Promise = page.waitForResponse(
        (r) => r.url().includes('/api/kb-shares/public/') && r.status() === 410,
        { timeout: 15_000 },
      );
      await buttonByName(previewModal, '读取快照').click();
      const resp410 = await resp410Promise;
      expect(resp410.status()).toBe(410);
      const errBox = previewModal.getByTestId('kb-share-preview-error');
      await expect(errBox).toBeVisible({ timeout: 10_000 });
      const errText = (await errBox.innerText()).trim();
      ev.domAssertions.previewErrorText = errText;
      await shot(page, ev, '04-kb-share-revoked-410-prompt');

      const prompt410Ok = errText.includes('HTTP 410') || errText.includes('已过期或已撤销');
      if (prompt410Ok) {
        point(ev, 'kb-shares.revoked-410-prompt', errText);
      } else {
        failPoint(ev, 'kb-shares.revoked-410-prompt', `实际提示="${errText}"；期望「链接已过期或已撤销（HTTP 410）」。` +
          `根因：kb-shares/labels.ts httpStatusOf(error) 读 error.response?.status，但 client.ts 拦截器 reject 的是 err.response.data + __status，` +
          `读到 undefined → 回落通用 kbShares.actionFailed「操作失败，请稍后重试」。`);
      }
      ev.domAssertions.previewErrorTextExpected = '链接已过期或已撤销（HTTP 410）';

      expect(pageErrors, pageErrors.join('\n')).toEqual([]);
      ev.domAssertions.pageErrors = [];
      point(ev, 'kb-shares.pageerror-empty');

      if (!prompt410Ok) {
        ev.status = 'failed';
        ev.failureMessage = `撤销后 410 专属提示未显示（实际：「${errText}」）`;
        saveEvidence(ev);
        throw new Error(ev.failureMessage);
      }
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

  test('5. /incident-postmortems：新建/发布 → 行动项增改 → 非 ADMIN 只见 published', async ({ page, request, browser }, testInfo) => {
    const ev = makeEvidence('incident-postmortems', '/incident-postmortems', testInfo);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));
    let incidentListDefect = false;
    const health = await requireRealStack(request);
    ev.httpAssertions.realStackProbe = { url: health, ok: true };
    try {
      const login = await apiLogin(request);
      const hdr = authHeader(login.token);
      const sfx = String(Date.now()).slice(-8);
      const title = `W17 事故复盘 ${sfx}`;

      await injectBrowserSession(page, login.token, login.refreshToken);
      await page.goto(`${WEB_BASE}/incident-postmortems`);
      await expect(page.getByTestId('incident-postmortems-page')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText('事故复盘').first()).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(800);
      const listErrVisible = await page.getByText('加载事故复盘失败').first().isVisible().catch(() => false);
      if (listErrVisible) await shot(page, ev, '00-incident-postmortem-list-error');
      const listProbeResp = await request.get(`${API_BASE}/api/incident-postmortems?page=1&pageSize=20`, { headers: hdr });
      const listProbeText = await listProbeResp.text();
      const listNoQueryResp = await request.get(`${API_BASE}/api/incident-postmortems`, { headers: hdr });
      ev.httpAssertions.incidentListProbe = { status: listProbeResp.status(), bodyPreview: listProbeText.slice(0, 500), noQueryStatus: listNoQueryResp.status(), uiLoadErrorVisible: listErrVisible };
      if (listProbeResp.status() === 400) {
        incidentListDefect = true;
        failPoint(ev, 'incident-postmortems.list-query-400', `GET /api/incident-postmortems?page=1&pageSize=20 → 400 ${listProbeText.slice(0, 220)}；UI 显示「加载事故复盘失败」(visible=${listErrVisible})。同端点无 query → ${listNoQueryResp.status()}。根因：ListIncidentPostmortemsQueryDto 的 page/pageSize 仅 @IsInt 无 @Type(() => Number)，query string 被判非整数。`);
      } else {
        point(ev, 'incident-postmortems.list-query-200');
      }

      await page.getByTestId('incident-postmortem-create').click();
      const createDrawer = page.locator('.ant-drawer:visible').filter({ hasText: '新建事故复盘' }).first();
      await expect(createDrawer).toBeVisible({ timeout: 10_000 });
      await createDrawer.locator('.ant-form-item').filter({ hasText: '事故标题' }).locator('input').first().fill(title);
      await createDrawer.getByPlaceholder('什么坏了、直白根因、为什么逃逸、可长期沿用的教训').fill(`W17 执行摘要 ${sfx}`);
      const createRespPromise = page.waitForResponse(
        (r) => r.url().endsWith('/api/incident-postmortems') && r.request().method() === 'POST',
        { timeout: 15_000 },
      );
      await page.getByTestId('incident-postmortem-create-submit').click();
      const createResp = await createRespPromise;
      expect(createResp.status()).toBe(201);
      const created = await apiData<{ id: string; title: string; status: string; severity: string; actionItems: Array<{ itemId: string; title: string; owner: string; status: string }> }>(createResp);
      expect(created.status).toBe('draft');
      ev.httpAssertions.postmortemCreated = { id: created.id, status: created.status, severity: created.severity };

      const detailDrawer = page.locator('.ant-drawer:visible').filter({ hasText: '复盘详情' }).first();
      await expect(detailDrawer).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => (await detailDrawer.locator('input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).includes(title), { timeout: 15_000 }).toBe(true);
      await expect(detailDrawer).toContainText('草稿');
      await expect(detailDrawer).toContainText('Sev3 一般');
      ev.domAssertions.detailDraft = { titleVisible: true, statusTag: '草稿' };
      point(ev, 'incident-postmortems.create-draft-opens-detail');
      await shot(page, ev, '01-incident-postmortem-detail-draft');

      // 行动项新增（详情抽屉内联 Form）
      const actionTitle = `W17 行动项 ${sfx}`;
      await detailDrawer.getByPlaceholder('行动项标题').fill(actionTitle);
      await detailDrawer.getByPlaceholder('负责人').fill('w17-owner');
      const addItemRespPromise = page.waitForResponse(
        (r) => r.url().includes(`/api/incident-postmortems/${created.id}/action-items`) && r.request().method() === 'POST',
        { timeout: 15_000 },
      );
      const actionForm = detailDrawer.locator('form').first();
      await actionForm.getByRole('button').first().click();
      const addItemResp = await addItemRespPromise;
      expect(addItemResp.status()).toBe(201);
      const afterAdd = await apiData<typeof created>(addItemResp);
      const newItem = afterAdd.actionItems.find((i) => i.title === actionTitle);
      expect(newItem, 'action item must exist in response').toBeTruthy();
      const itemRow = detailDrawer.getByTestId(`incident-postmortem-item-${newItem!.itemId}`);
      await expect(itemRow).toBeVisible({ timeout: 15_000 });
      await expect(itemRow).toContainText(actionTitle);
      await expect(itemRow).toContainText('w17-owner');
      ev.httpAssertions.actionItemAdded = newItem;
      ev.domAssertions.actionItemAdded = { itemId: newItem!.itemId, rowVisible: true };
      point(ev, 'incident-postmortems.action-item-add', `itemId=${newItem!.itemId}`);
      await shot(page, ev, '02-incident-postmortem-action-item-added');

      // 行动项状态更新：未开始 → 已完成（PATCH），进度 100%。
      await itemRow.locator('.ant-select').first().click();
      const donePromise = page.waitForResponse(
        (r) => r.url().includes(`/api/incident-postmortems/${created.id}/action-items/${newItem!.itemId}`) && r.request().method() === 'PATCH',
        { timeout: 15_000 },
      );
      await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '已完成' }).first().click();
      const doneResp = await donePromise;
      expect(doneResp.status()).toBe(200);
      const afterDone = await apiData<typeof created>(doneResp);
      expect(afterDone.actionItems.find((i) => i.itemId === newItem!.itemId)?.status).toBe('done');
      await expect(itemRow).toContainText('已完成');
      const progressVal = await detailDrawer.locator('.ant-progress').first().evaluate((el) => el.getAttribute('aria-valuenow') ?? el.textContent ?? '');
      ev.domAssertions.actionProgress = progressVal;
      expect(progressVal.includes('100'), `progress=${progressVal}`).toBe(true);
      ev.httpAssertions.actionItemUpdated = { itemId: newItem!.itemId, status: 'done' };
      point(ev, 'incident-postmortems.action-item-status-done', 'PATCH 200 + DOM 已完成 + 进度 100%');
      await shot(page, ev, '03-incident-postmortem-action-item-done');

      // 发布：详情抽屉发布按钮 → Popconfirm → POST publish 200 → 只读告示 + 已发布。
      await detailDrawer.getByTestId('incident-postmortem-publish').click();
      const publishPromise = page.waitForResponse(
        (r) => r.url().includes(`/api/incident-postmortems/${created.id}/publish`) && r.request().method() === 'POST',
        { timeout: 15_000 },
      );
      await page.locator('.ant-popconfirm:visible .ant-btn-primary').click();
      const publishResp = await publishPromise;
      expect(publishResp.status()).toBe(200);
      const published = await apiData<typeof created & { publishedAt: string | null }>(publishResp);
      expect(published.status).toBe('published');
      expect(published.publishedAt).toBeTruthy();
      await expect(detailDrawer).toContainText('已发布的复盘正文只读，仍可更新行动项进度。', { timeout: 15_000 });
      await expect(detailDrawer).toContainText('已发布');
      await expect(detailDrawer.getByTestId('incident-postmortem-save')).toHaveCount(0);
      ev.httpAssertions.postmortemPublished = { status: published.status, publishedAt: published.publishedAt };
      point(ev, 'incident-postmortems.publish', 'POST 200 + publishedAt + 只读提示');
      await shot(page, ev, '04-incident-postmortem-published');

      await detailDrawer.getByRole('button', { name: '关闭' }).click({ force: true });
      if (!incidentListDefect) {
        const listRow = page.locator('tbody tr.ant-table-row').filter({ hasText: title }).first();
        await expect(listRow).toBeVisible({ timeout: 15_000 });
        await expect(listRow).toContainText('已发布');
        await expect(page.getByTestId(`incident-postmortem-publish-${created.id}`)).toHaveCount(0);
        ev.domAssertions.publishedListRow = { text: (await listRow.innerText()).replace(/\s+/g, ' ').trim() };
      } else {
        ev.domAssertions.publishedListRowSkippedByListDefect = true;
      }

      const detailHttp = await apiData<{ status: string; actionItems: Array<{ itemId: string; status: string }> }>(
        await request.get(`${API_BASE}/api/incident-postmortems/${created.id}`, { headers: hdr }),
      );
      expect(detailHttp.status).toBe('published');
      expect(detailHttp.actionItems.find((i) => i.itemId === newItem!.itemId)?.status).toBe('done');
      ev.httpAssertions.detailAfterPublish = { status: detailHttp.status, actionStatus: 'done' };

      if (hasPg()) {
        const dbStatus = pgQuery(`SELECT status || '|' || ("publishedAt" IS NOT NULL)::text FROM incident_postmortems WHERE id=${sqlLit(created.id)}`);
        ev.dbAssertions.afterPublish = dbStatus;
        expect(dbStatus.startsWith('published|true')).toBe(true);
        const dbItems = pgQuery(`SELECT "actionItems"::text FROM incident_postmortems WHERE id=${sqlLit(created.id)}`);
        expect(dbItems).toContain('"status": "done"');
      }

      // 非 ADMIN：只见 published。先建一条 draft（API）和一个 role=user 的账号。
      const draftTitle = `W17 草稿复盘 ${sfx}`;
      const draftResp = await request.post(`${API_BASE}/api/incident-postmortems`, {
        headers: hdr,
        data: { title: draftTitle, severity: 'sev3', status: 'draft' },
      });
      expect(draftResp.status()).toBe(201);
      const draft = await apiData<{ id: string }>(draftResp);

      const uname = `w17user${sfx}`;
      const userResp = await request.post(`${API_BASE}/api/users`, {
        headers: hdr,
        data: { username: uname, email: `${uname}@example.com`, password: 'W17User!Passw0rd', role: 'user' },
      });
      expect([200, 201], await userResp.text().catch(() => '')).toContain(userResp.status());
      const user = await apiData<{ id: number; username: string; role: string }>(userResp);
      expect(user.role).toBe('user');
      const login2 = await apiLogin(request, uname, 'W17User!Passw0rd');

      const list2Resp = await request.get(`${API_BASE}/api/incident-postmortems`, { headers: authHeader(login2.token) });
      expect(list2Resp.status()).toBe(200);
      const list2 = await apiData<{ items: Array<{ id: string; title: string; status: string }>; total: number }>(list2Resp);
      expect(list2.items.every((i) => i.status === 'published'), 'non-admin API list must only contain published').toBe(true);
      expect(list2.items.some((i) => i.id === created.id)).toBe(true);
      expect(list2.items.some((i) => i.id === draft.id)).toBe(false);
      const draftDetail = await request.get(`${API_BASE}/api/incident-postmortems/${draft.id}`, { headers: authHeader(login2.token) });
      expect(draftDetail.status()).toBe(404);
      ev.httpAssertions.nonAdminVisibility = { total: list2.total, allPublished: true, publishedVisible: true, draftHidden: true, draftDetailStatus: draftDetail.status };
      point(ev, 'incident-postmortems.nonadmin-api-visible-published-only');

      const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      const page2 = await ctx.newPage();
      const pageErrors2: Error[] = [];
      page2.on('pageerror', (e) => pageErrors2.push(e));
      await injectBrowserSession(page2, login2.token, login2.refreshToken);
      await page2.goto(`${WEB_BASE}/incident-postmortems`);
      await expect(page2.getByTestId('incident-postmortems-page')).toBeVisible({ timeout: 20_000 });
      if (!incidentListDefect) {
        await expect(page2.locator('tbody tr.ant-table-row').filter({ hasText: title }).first()).toBeVisible({ timeout: 15_000 });
        await expect(page2.getByText(draftTitle)).toHaveCount(0);
        ev.domAssertions.nonAdminBrowser = { publishedTitleVisible: true, draftTitleHidden: true, pageErrors: [] };
        point(ev, 'incident-postmortems.nonadmin-browser-published-only');
      } else {
        await expect(page2.getByText('加载事故复盘失败').first()).toBeVisible({ timeout: 15_000 });
        ev.domAssertions.nonAdminBrowser = { listPageLoadErrorVisible: true, pageErrors: [] };
      }
      await shot(page2, ev, '05-incident-postmortem-nonadmin-published-only');
      expect(pageErrors2, pageErrors2.join('\n')).toEqual([]);
      await ctx.close();

      expect(pageErrors, pageErrors.join('\n')).toEqual([]);
      ev.domAssertions.pageErrors = [];
      point(ev, 'incident-postmortems.pageerror-empty');
      if (incidentListDefect) {
        ev.status = 'failed';
        ev.failureMessage = 'DEFECT: /incident-postmortems 列表 GET page=1&pageSize=20 返回 400（ListIncidentPostmortemsQueryDto 数字字段缺 @Type(() => Number)）';
        saveEvidence(ev);
        throw new Error(ev.failureMessage);
      }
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

  test('6. /executor-network-policies：全局策略保存 → 执行器覆写 → 生效预览', async ({ page, request }, testInfo) => {
    const ev = makeEvidence('executor-network-policies', '/executor-network-policies', testInfo);
    const pageErrors: Error[] = [];
    page.on('pageerror', (e) => pageErrors.push(e));
    const health = await requireRealStack(request);
    ev.httpAssertions.realStackProbe = { url: health, ok: true };
    let executorAllowHostsDefect = false;
    try {
      const login = await apiLogin(request);
      const hdr = authHeader(login.token);
      const sfx = String(Date.now()).slice(-8);
      const execId = `w17-exec-${sfx}`;
      const proxyGlobal = 'http://w17-proxy.internal:8080';
      const noProxy = 'localhost,127.0.0.1,.w17.internal';
      const hostGlobal = `api.w17.example.com`;
      const proxyOverride = 'http://w17-override.internal:9090';
      const hostOverride = `override.w17.example.com`;

      await injectBrowserSession(page, login.token, login.refreshToken);
      await page.goto(`${WEB_BASE}/executor-network-policies`);
      await expect(page.getByTestId('executor-network-policies-page')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText('执行器出网策略').first()).toBeVisible({ timeout: 15_000 });

      const globalCard = page.locator('.ant-card').filter({ hasText: '全局出网策略' }).first();
      await globalCard.getByPlaceholder('http://proxy.example.internal:8080').fill(proxyGlobal);
      await globalCard.getByPlaceholder('localhost,127.0.0.1,.internal.example.com').fill(noProxy);
      await globalCard.getByPlaceholder('-----BEGIN CERTIFICATE-----').fill('-----BEGIN CERTIFICATE-----\nW17E2ECERT\n-----END CERTIFICATE-----');
      const gAllow = globalCard.locator('.ant-form-item').filter({ hasText: '白名单主机' }).first();
      const gAllowInput = gAllow.locator('input').first();
      await gAllowInput.click();
      await gAllowInput.fill(hostGlobal);
      await gAllowInput.press('Enter');
      await expect(gAllow).toContainText(hostGlobal, { timeout: 5000 });

      const globalSavePromise = page.waitForResponse(
        (r) => r.url().endsWith('/api/executor-network-policies/global') && r.request().method() === 'PUT',
        { timeout: 15_000 },
      );
      await buttonByName(globalCard, '保存全局策略').click();
      const globalSaveResp = await globalSavePromise;
      expect(globalSaveResp.status()).toBe(200);
      const globalReqBody = globalSaveResp.request().postDataJSON() as Record<string, unknown>;
      const savedGlobal = await apiData<{ scope: string; proxyUrl: string; noProxy: string; allowHosts: string[]; caCert: string | null; caCertConfigured: boolean; denyPrivateNetwork: boolean; enabled: boolean }>(globalSaveResp);
      expect(savedGlobal.scope).toBe('global');
      expect(savedGlobal.proxyUrl).toBe(proxyGlobal);
      expect(savedGlobal.noProxy).toBe(noProxy);
      const allowHostsSaved = Array.isArray(savedGlobal.allowHosts) && savedGlobal.allowHosts.includes(hostGlobal);
      ev.httpAssertions.globalSaveRequestBody = globalReqBody;
      if (!allowHostsSaved) {
        executorAllowHostsDefect = true;
        failPoint(ev, 'executor-network-policies.global-allowhosts-save',
          `白名单 tag 已在表单显示并回显 "${hostGlobal}"，但 PUT /api/executor-network-policies/global 请求体无 allowHosts 字段（postData=${JSON.stringify(globalReqBody)}），响应 allowHosts=${JSON.stringify(savedGlobal.allowHosts)}；重载后仍为空。`);
      } else {
        point(ev, 'executor-network-policies.global-allowhosts-save');
      }
      expect(savedGlobal.caCert).toBe('***REDACTED***');
      expect(savedGlobal.caCertConfigured).toBe(true);
      ev.httpAssertions.globalSaved = savedGlobal;
      point(ev, 'executor-network-policies.global-save', JSON.stringify(savedGlobal));

      const listAfterGlobal = await apiData<{ items: Array<Record<string, unknown>> }>(
        await request.get(`${API_BASE}/api/executor-network-policies`, { headers: hdr }),
      );
      const globalRow = listAfterGlobal.items.find((i) => i.scope === 'global');
      expect(globalRow?.proxyUrl).toBe(proxyGlobal);
      ev.httpAssertions.listAfterGlobal = { globalProxyUrl: globalRow?.proxyUrl, allowHosts: globalRow?.allowHosts };
      await shot(page, ev, '01-executor-network-policy-global-saved');

      // 全局生效预览（保存后 loadPreview('') 自动拉）与 HTTP effective 对齐。
      const effGlobalResp = await request.get(`${API_BASE}/api/executor-network-policies/effective`, { headers: hdr });
      expect(effGlobalResp.status()).toBe(200);
      const effGlobal = await apiData<{ source: string; proxyUrl: string | null; noProxy: string | null; allowHosts: string[]; processEnv: Record<string, string> }>(effGlobalResp);
      expect(effGlobal.source).toBe('global');
      expect(effGlobal.proxyUrl).toBe(proxyGlobal);
      expect(effGlobal.processEnv.HTTP_PROXY).toBe(proxyGlobal);
      expect(effGlobal.processEnv.HTTPS_PROXY).toBe(proxyGlobal);
      expect(effGlobal.processEnv.NO_PROXY).toBe(noProxy);
      const previewCard = page.locator('.ant-card').filter({ hasText: '生效策略预览' }).first();
      await expect(previewCard).toContainText('全局策略', { timeout: 15_000 });
      await expect(previewCard).toContainText(proxyGlobal);
      if (!executorAllowHostsDefect) await expect(previewCard).toContainText(hostGlobal);
      await expect(previewCard.locator('pre')).toContainText('HTTP_PROXY');
      ev.httpAssertions.effectiveGlobal = { source: effGlobal.source, proxyUrl: effGlobal.proxyUrl, processEnv: effGlobal.processEnv };
      ev.domAssertions.effectiveGlobal = { sourceLabel: '全局策略', proxyVisible: true, envVisible: true };
      point(ev, 'executor-network-policies.effective-global-preview', 'source=global + processEnv HTTP_PROXY/HTTPS_PROXY/NO_PROXY');
      await shot(page, ev, '02-executor-network-policy-effective-global');

      // 新增执行器覆写：executorId + 自定义代理 + 自定义白名单。
      await buttonByName(page, '新增覆写').click();
      const drawer = page.locator('.ant-drawer:visible').filter({ hasText: '新增执行器出网覆写' }).first();
      await expect(drawer).toBeVisible({ timeout: 10_000 });
      await drawer.getByPlaceholder('输入执行器地址或 ID').fill(execId);

      const proxyItem = drawer.locator('.ant-form-item').filter({ hasText: '代理地址' }).first();
      await chooseSelectOption(page, proxyItem.locator('.ant-select').first(), '自定义值');
      await drawer.getByPlaceholder('http://proxy.example.internal:8080').fill(proxyOverride);

      const allowItem = drawer.locator('.ant-form-item').filter({ hasText: '白名单主机' }).first();
      const allowSelects = allowItem.locator('.ant-select');
      await chooseSelectOption(page, allowSelects.first(), '自定义值');
      const allowInput = allowItem.locator('input').last();
      await allowInput.click();
      await allowInput.fill(hostOverride);
      await allowInput.press('Enter');
      await expect(allowItem).toContainText(hostOverride, { timeout: 5000 });

      const overrideSavePromise = page.waitForResponse(
        (r) => r.url().includes(`/api/executor-network-policies/executor/${execId}`) && r.request().method() === 'PUT',
        { timeout: 15_000 },
      );
      await buttonByName(drawer, '保存').click();
      const overrideSaveResp = await overrideSavePromise;
      expect(overrideSaveResp.status()).toBe(200);
      const savedOverride = await apiData<{ scope: string; executorId: string; proxyUrl: string; allowHosts: string[]; noProxy: string | null; enabled: boolean }>(overrideSaveResp);
      expect(savedOverride.scope).toBe('executor');
      expect(savedOverride.executorId).toBe(execId);
      expect(savedOverride.proxyUrl).toBe(proxyOverride);
      expect(savedOverride.allowHosts).toContain(hostOverride);
      ev.httpAssertions.executorOverrideSaved = savedOverride;
      point(ev, 'executor-network-policies.executor-override-save', JSON.stringify({ executorId: execId, proxyUrl: savedOverride.proxyUrl, allowHosts: savedOverride.allowHosts }));

      await expect(drawer).toHaveCount(0, { timeout: 10_000 });
      const overrideRow = page.locator('tbody tr.ant-table-row').filter({ hasText: execId }).first();
      await expect(overrideRow).toBeVisible({ timeout: 15_000 });
      await expect(overrideRow).toContainText(proxyOverride);
      await expect(overrideRow).toContainText(hostOverride);
      ev.domAssertions.overrideRow = { text: (await overrideRow.innerText()).replace(/\s+/g, ' ').trim() };
      await shot(page, ev, '03-executor-network-policy-override-saved');

      // 生效策略预览（executor）：填 executorId → 刷新 → GET effective?executorId=...
      await previewCard.getByPlaceholder('不填则预览全局生效策略').fill(execId);
      const effExecPromise = page.waitForResponse(
        (r) => r.url().includes('/api/executor-network-policies/effective') && new URL(r.url()).searchParams.get('executorId') === execId,
        { timeout: 15_000 },
      );
      await buttonByName(previewCard, '刷新').click();
      const effExecResp = await effExecPromise;
      expect(effExecResp.status()).toBe(200);
      const effExec = await apiData<{ source: string; proxyUrl: string | null; allowHosts: string[]; processEnv: Record<string, string> }>(effExecResp);
      expect(effExec.source).toBe('executor');
      expect(effExec.proxyUrl).toBe(proxyOverride);
      expect(effExec.allowHosts).toEqual([hostOverride]);
      expect(effExec.processEnv.HTTP_PROXY).toBe(proxyOverride);
      ev.httpAssertions.effectiveExecutor = effExec;
      await expect(previewCard).toContainText('执行器覆写', { timeout: 15_000 });
      await expect(previewCard).toContainText(proxyOverride);
      await expect(previewCard).toContainText(hostOverride);
      ev.domAssertions.effectiveExecutor = { sourceLabel: '执行器覆写', proxyVisible: true, allowHostsVisible: true };
      point(ev, 'executor-network-policies.effective-executor-preview', 'source=executor + 覆写代理 + 白名单');
      await shot(page, ev, '04-executor-network-policy-effective-executor');

      if (hasPg()) {
        const dbRows = pgQuery(`SELECT scope || '|' || COALESCE("executorId",'') || '|' || COALESCE("proxyUrl",'') || '|' || ("caCert" IS NOT NULL)::text || '|' || "allowHosts"::text FROM executor_network_policies ORDER BY scope`);
        ev.dbAssertions.executorNetworkPolicies = dbRows;
        expect(dbRows).toContain(`global||${proxyGlobal}|true`);
        expect(dbRows).toContain(`executor|${execId}|${proxyOverride}`);
      }

      expect(pageErrors, pageErrors.join('\n')).toEqual([]);
      ev.domAssertions.pageErrors = [];
      point(ev, 'executor-network-policies.pageerror-empty');
      if (executorAllowHostsDefect) {
        ev.status = 'failed';
        ev.failureMessage = 'DEFECT: /executor-network-policies 全局策略白名单 allowHosts 无法经 UI 保存（PUT 请求体缺 allowHosts 字段）';
        saveEvidence(ev);
        throw new Error(ev.failureMessage);
      }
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

test.afterAll(async () => {
  const cases = Array.from(evidenceByTestId.values()).map((e) => ({
    caseId: e.caseId, route: e.route, status: e.status, durationMs: e.durationMs ?? 0,
    assertionPoints: e.assertionPoints, screenshots: e.screenshots, gaps: e.gaps,
  }));
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(join(SHOT_DIR, `wave17-run-summary-${SUITE_RUN_ID}.json`), JSON.stringify({ suiteRunId: SUITE_RUN_ID, cases }, null, 2));
});
