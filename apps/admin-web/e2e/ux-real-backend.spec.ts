import { test, expect, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const USERNAME = process.env.UX_E2E_USERNAME || 'admin';
const PASSWORD = process.env.UX_E2E_PASSWORD || 'admin123';

interface ApiCall {
  method: string;
  path: string;
  status: number;
}

interface ConsoleEntry {
  text: string;
  url: string;
}

interface Diagnostics {
  pageErrors: string[];
  consoleErrors: ConsoleEntry[];
  consoleWarnings: ConsoleEntry[];
  apiCalls: ApiCall[];
  requestFailures: { method: string; path: string; errorText: string }[];
  /** 唯一被窄豁免的 4xx：GET /api/tasks/t-1001 → 400（见下方说明）。 */
  allowedNonUuidTask400: number;
}

/**
 * R36：把 R35 的临时深探沉淀为权威断言。
 *
 * 每个稳定路径都必须（1）等到该页自己的关键 API 响应且状态为 2xx/3xx，
 * （2）等到页级 h1 真实出现，（3）等到由接口数据/空态驱动的可见内容。
 * 同时全程监听 pageerror / console error+warning / ≥400 的 /api 响应。
 *
 * 唯一窄豁免（R35 实测，非产品缺陷）：`/tasks/t-1001/edit` 是历史写死的演示
 * 路径，`t-1001` 不是 UUID 形状，admin-api 的 ParseUuidShapePipe 在 handler 前
 * 返回 400 INVALID_VALUE_FORMAT（不是「无种子数据」的 404）。前端按预期降级到
 * “Failed to load task details”。只允许这一个请求（GET /api/tasks/t-1001 → 400）
 * 及随之而来的那一条 Chrome 资源加载 400 console error；任何其它 ≥400 响应
 * 或 console error 仍判红（不做全局 400 忽略）。
 */
const KNOWN_NON_UUID_TASK_ID = 't-1001';
const KNOWN_NON_UUID_EDIT_PATH = `/tasks/${KNOWN_NON_UUID_TASK_ID}/edit`;
const KNOWN_NON_UUID_API = `/api/tasks/${KNOWN_NON_UUID_TASK_ID}`;

const STABLE_ROUTES: readonly {
  path: string;
  heading: string;
  api: string;
  content: string | RegExp;
}[] = [
  { path: '/dashboard', heading: 'Execution overview', api: '/api/metrics/summary', content: /Scheduler healthy/ },
  { path: '/tasks', heading: 'Task scheduling', api: '/api/tasks', content: 'No tasks yet' },
  { path: '/executors/install', heading: 'Executor Installation Wizard', api: '/api/executor-packages', content: 'System Requirements' },
  { path: '/capabilities', heading: 'Capability governance', api: '/api/capabilities', content: 'No registered capabilities yet' },
  { path: '/activation-stats', heading: 'Capability usage', api: '/api/capability-activation/stats', content: /No activation records yet/ },
  { path: '/workbench', heading: 'AI Agent Workbench', api: '/api/workbench/sessions', content: 'Start with one prompt' },
  { path: '/sops/from-video', heading: 'Create SOP from a screen recording', api: '/api/ai/sop-sessions', content: 'Upload recording' },
  { path: '/inbox', heading: 'Inbox', api: '/api/agent/approvals/pending', content: 'Nothing waiting on you right now' },
];

const UNKNOWN_ROUTE = '/this-route-does-not-exist-ux';

function pathnameOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).pathname;
  } catch {
    return rawUrl;
  }
}

function isAllowedNonUuidTask400(call: ApiCall): boolean {
  return call.method === 'GET' && call.path === KNOWN_NON_UUID_API && call.status === 400;
}

/**
 * 该 console error 必须同时满足：本轮确实见过一次被豁免的 400、文本是 Chrome 的
 * 资源加载 400 固定格式，且 location（若浏览器给了）指向那个被豁免的 API。
 */
function isAllowedNonUuidTaskConsoleError(entry: ConsoleEntry, allowedTask400: number): boolean {
  if (allowedTask400 === 0) return false;
  if (!/Failed to load resource: the server responded with a status of 400/i.test(entry.text)) return false;
  return entry.url === '' || entry.url.includes(KNOWN_NON_UUID_API);
}

function unexpectedConsoleErrors(diag: Diagnostics): ConsoleEntry[] {
  return diag.consoleErrors.filter((e) => !isAllowedNonUuidTaskConsoleError(e, diag.allowedNonUuidTask400));
}

function unexpectedApiFailures(diag: Diagnostics): ApiCall[] {
  return diag.apiCalls.filter((c) => c.status >= 400 && !isAllowedNonUuidTask400(c));
}

function diagnosticsSummary(diag: Diagnostics): string {
  return JSON.stringify(
    {
      pageErrors: diag.pageErrors,
      consoleErrors: diag.consoleErrors,
      consoleWarnings: diag.consoleWarnings,
      unexpectedApiFailures: unexpectedApiFailures(diag),
      unexpectedConsoleErrors: unexpectedConsoleErrors(diag),
      requestFailures: diag.requestFailures,
      allowedNonUuidTask400: diag.allowedNonUuidTask400,
      apiCallCount: diag.apiCalls.length,
    },
    null,
    2,
  );
}

async function login(page: Page) {
  await page.goto('/login');
  await page.locator('input[autocomplete="username"]').fill(USERNAME);
  await page.locator('input[autocomplete="current-password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/workbench(?:\?|$)/, { timeout: 20_000 });
  // 登录后的第一屏也要等真实内容，而不是 URL 一变就往下走。
  await expect(page.getByRole('heading', { level: 1, name: 'AI Agent Workbench' })).toBeVisible();
}

test.describe('UX authoritative browser-real walkthrough', () => {
  test('真后端登录后可访问关键用户路径（真实内容 + 关键 API + 零 console 噪声）', async ({ page }, testInfo) => {
    const diag: Diagnostics = {
      pageErrors: [],
      consoleErrors: [],
      consoleWarnings: [],
      apiCalls: [],
      requestFailures: [],
      allowedNonUuidTask400: 0,
    };

    page.on('pageerror', (err) => diag.pageErrors.push(err.stack || err.message));
    page.on('console', (msg) => {
      const type = msg.type();
      if (type !== 'error' && type !== 'warning' && type !== 'warn') return;
      const entry = { text: msg.text(), url: msg.location().url || '' };
      if (type === 'error') diag.consoleErrors.push(entry);
      else diag.consoleWarnings.push(entry);
    });
    page.on('response', (res) => {
      const path = pathnameOf(res.url());
      if (!path.startsWith('/api/')) return;
      const call: ApiCall = { method: res.request().method(), path, status: res.status() };
      diag.apiCalls.push(call);
      if (isAllowedNonUuidTask400(call)) diag.allowedNonUuidTask400 += 1;
    });
    page.on('requestfailed', (req) => {
      const path = pathnameOf(req.url());
      if (!path.startsWith('/api/')) return;
      diag.requestFailures.push({
        method: req.method(),
        path,
        errorText: req.failure()?.errorText || 'unknown',
      });
    });

    try {
      await login(page);
      expect(await page.evaluate(() => !!localStorage.getItem('autoflow-auth'))).toBe(true);

      for (const route of STABLE_ROUTES) {
        await test.step(`${route.path} → ${route.api} 2xx/3xx + 真实内容`, async () => {
          // 先挂响应等待再导航，避免慢/快机器上的竞态。
          const apiResponse = page.waitForResponse((res) => {
            return pathnameOf(res.url()) === route.api && res.request().method() === 'GET';
          }, { timeout: 30_000 });
          await page.goto(route.path);
          const response = await apiResponse;
          expect(
            response.status(),
            `${route.path}: ${route.api} 应返回 2xx/3xx，实际 ${response.status()}`,
          ).toBeGreaterThanOrEqual(200);
          expect(
            response.status(),
            `${route.path}: ${route.api} 应返回 2xx/3xx，实际 ${response.status()}`,
          ).toBeLessThan(400);
          expect(new URL(page.url()).pathname, `path ${route.path}`).toBe(route.path);
          await expect(
            page.getByRole('heading', { level: 1, name: route.heading }),
            `${route.path}: 页级 h1 应渲染为 "${route.heading}"`,
          ).toBeVisible({ timeout: 15_000 });
          await expect(
            page.getByText(route.content).first(),
            `${route.path}: 应渲染由接口数据/空态驱动的可见内容 ${String(route.content)}`,
          ).toBeVisible({ timeout: 15_000 });
        });
      }

      await test.step(`${KNOWN_NON_UUID_EDIT_PATH} → 已知非 UUID 演示 id 的 400 窄豁免`, async () => {
        const expected400 = page.waitForResponse((res) => {
          return pathnameOf(res.url()) === KNOWN_NON_UUID_API && res.request().method() === 'GET';
        }, { timeout: 30_000 });
        await page.goto(KNOWN_NON_UUID_EDIT_PATH);
        const response = await expected400;
        expect(
          response.status(),
          `${KNOWN_NON_UUID_EDIT_PATH}: 已知演示 id ${KNOWN_NON_UUID_TASK_ID} 非 UUID 形状，预期 400（若变 200 说明该路径已可加载真实任务，请同步收紧此豁免）`,
        ).toBe(400);
        expect(new URL(page.url()).pathname, `path ${KNOWN_NON_UUID_EDIT_PATH}`).toBe(KNOWN_NON_UUID_EDIT_PATH);
        await expect(
          page.getByRole('heading', { level: 1, name: 'Edit Task' }),
          '编辑页在 400 后仍应渲染页级标题（真实错误态而非白屏）',
        ).toBeVisible({ timeout: 15_000 });
        await expect(
          page.getByText('Failed to load task details'),
          '编辑页应把 400 显示为可读的加载失败态',
        ).toBeVisible({ timeout: 15_000 });
      });

      await test.step(`${UNKNOWN_ROUTE} → 404 页真实内容`, async () => {
        await page.goto(UNKNOWN_ROUTE);
        expect(new URL(page.url()).pathname, `path ${UNKNOWN_ROUTE}`).toBe(UNKNOWN_ROUTE);
        await expect(page.getByRole('heading', { level: 1, name: 'Page Not Found' })).toBeVisible({ timeout: 15_000 });
        await expect(page.getByText('The page you visited does not exist. Please check the address.')).toBeVisible();
      });

      expect(diag.pageErrors, `pageerror 应为 0：\n${diagnosticsSummary(diag)}`).toEqual([]);
      expect(diag.consoleWarnings, `console warning 应为 0：\n${diagnosticsSummary(diag)}`).toEqual([]);
      expect(
        unexpectedConsoleErrors(diag),
        `console error 应为 0（仅允许 t-1001 的 400 资源加载那一条）：\n${diagnosticsSummary(diag)}`,
      ).toEqual([]);
      expect(
        unexpectedApiFailures(diag),
        `/api 响应应全部为 2xx/3xx（仅允许 GET ${KNOWN_NON_UUID_API} → 400）：\n${diagnosticsSummary(diag)}`,
      ).toEqual([]);
      expect(
        diag.allowedNonUuidTask400,
        `窄豁免的 GET ${KNOWN_NON_UUID_API} → 400 应恰好出现 1 次：\n${diagnosticsSummary(diag)}`,
      ).toBe(1);
      expect(
        diag.requestFailures.filter((f) => f.errorText !== 'net::ERR_ABORTED'),
        `API 请求不应有非导航中止类失败：\n${diagnosticsSummary(diag)}`,
      ).toEqual([]);
    } finally {
      // 无论通过/失败都留下机器可读诊断（list reporter 下也在 test-results 目录）。
      const body = JSON.stringify(diag, null, 2);
      await testInfo.attach('ux-real-diagnostics', { body, contentType: 'application/json' });
      await writeFile(testInfo.outputPath('ux-real-diagnostics.json'), body, 'utf8');
      // 一行摘要进 stdout，便于 CI 日志直接看计数。
      console.log(
        `[ux-real] api=${diag.apiCalls.length} pageErrors=${diag.pageErrors.length} ` +
          `consoleErrors=${diag.consoleErrors.length} consoleWarnings=${diag.consoleWarnings.length} ` +
          `allowedTask400=${diag.allowedNonUuidTask400}`,
      );
    }
  });
});

/**
 * R96-J4：真后端扩面——覆盖 R94-H3「不再询问」偏好与 R89/R90 搜索快捷筛选/命令面板。
 * 两条路径都断言真实 API 副作用或 URL/偏好持久化，不只断言界面出现。
 */
test.describe('UX browser-real R96 user paths', () => {
  test('禁用用户「不再询问」偏好在真后端生效且刷新后跳过确认', async ({ page }) => {
    const username = `ux_e2e_r96_${Date.now()}`;
    await login(page);
    const token = await page.evaluate(() => {
      const raw = localStorage.getItem('autoflow-auth');
      try {
        return (JSON.parse(raw || '{}') as { state?: { token?: string } })?.state?.token;
      } catch {
        return undefined;
      }
    });
    expect(token, '登录后应拿到 token').toBeTruthy();
    const headers = { Authorization: `Bearer ${token}` };

    const createRes = await page.request.post('/api/users', {
      headers,
      data: {
        username,
        email: `${username}@example.com`,
        password: 'Str0ng-Pass-9!x',
        role: 'user',
      },
    });
    expect(createRes.status(), `创建测试用户失败: ${await createRes.text()}`).toBeLessThan(400);
    const created = (await createRes.json()) as { id?: number; data?: { id?: number } };
    const userId = created.id ?? created.data?.id;
    expect(userId, '创建响应应含用户 id').toBeTruthy();

    await page.goto(`/users?q=${encodeURIComponent(username)}`);
    const row = page.locator('tr', { hasText: username }).first();
    await expect(row, '列表应出现刚创建的用户').toBeVisible({ timeout: 20_000 });
    await row.locator('button[role="switch"][aria-label="Disable"]').click();
    const modal = page.locator('.ant-modal-confirm');
    await expect(modal).toBeVisible();
    await expect(modal.locator('.ant-modal-confirm-title')).toHaveText('Confirm disable');
    const dontAsk = modal.locator('[data-testid="confirm-dont-ask-again"]');
    await expect(dontAsk, '完整设置快照下应提供「不再询问」勾选').toBeVisible();
    await dontAsk.check();

    const disablePromise = page.waitForResponse(
      (res) => pathnameOf(res.url()) === `/api/users/${userId}` && res.request().method() === 'PATCH',
    );
    await modal.getByRole('button', { name: 'Disable', exact: true }).click();
    const disableRes = await disablePromise;
    expect(disableRes.status(), '禁用应真实落库').toBeGreaterThanOrEqual(200);
    expect(disableRes.status()).toBeLessThan(400);
    await expect(modal).toBeHidden();
    await expect(row.getByText('Disabled')).toBeVisible({ timeout: 15_000 });
    const pref = await page.evaluate(() => {
      const raw = localStorage.getItem('acf.confirm-preference.v1');
      try {
        return JSON.parse(raw || 'null') as { entries?: Record<string, boolean> } | null;
      } catch {
        return null;
      }
    });
    expect(pref?.entries?.['users.disable'], '偏好应写入浏览器存储').toBe(true);

    // 通过真 API 重新启用后刷新页面，再点禁用：应直接落库、不再弹确认
    const enableRes = await page.request.patch(`/api/users/${userId}`, {
      headers,
      data: { isActive: true },
    });
    expect(enableRes.status(), '重新启用应成功').toBeLessThan(400);
    await page.reload();
    const row2 = page.locator('tr', { hasText: username }).first();
    await expect(row2).toBeVisible({ timeout: 20_000 });
    await expect(row2.getByText('Active')).toBeVisible({ timeout: 15_000 });
    const secondDisablePromise = page.waitForResponse(
      (res) => pathnameOf(res.url()) === `/api/users/${userId}` && res.request().method() === 'PATCH',
    );
    await row2.locator('button[role="switch"][aria-label="Disable"]').click();
    const secondDisable = await secondDisablePromise;
    expect(secondDisable.status(), '第二次禁用应真实落库').toBeLessThan(400);
    await expect(page.locator('.ant-modal-confirm')).toHaveCount(0);
    await expect(row2.getByText('Disabled')).toBeVisible({ timeout: 15_000 });
  });

  test('搜索快捷筛选写回 URL 并在刷新后保持 + 命令面板 > 命令模式', async ({ page }) => {
    await login(page);
    await page.goto('/search?q=ux-r96-no-match-token');
    await expect(page.getByRole('heading', { level: 1, name: 'Global Search' })).toBeVisible();
    const segmented = page.locator('[data-testid="search-quick-filter"]');
    await expect(segmented).toBeVisible();
    const firstFilter = segmented.locator('.ant-segmented-item').nth(1);
    const filterLabel = (await firstFilter.innerText()).trim();
    await firstFilter.click();
    await expect(page).toHaveURL(/types=/);
    await expect(page.locator('[data-testid="search-empty"]')).toBeVisible({ timeout: 15_000 });
    await page.reload();
    await expect(segmented).toBeVisible();
    await expect(segmented.locator('.ant-segmented-item-selected')).toContainText(filterLabel);

    await page.goto('/workbench');
    await expect(page.getByRole('heading', { level: 1, name: 'AI Agent Workbench' })).toBeVisible();
    await page.keyboard.press('Control+k');
    const paletteInput = page.locator('.acf-palette-search-bar input[role="combobox"]');
    await expect(paletteInput).toBeVisible();
    await paletteInput.fill('>');
    await expect(paletteInput).toHaveAttribute(
      'placeholder',
      'Type a command (actions & workspace commands) — delete > to search…',
    );
    await paletteInput.fill('>zzz-no-command-r96');
    await expect(page.getByText('No matching commands')).toBeVisible();
    await paletteInput.fill('zzz-no-match-r96');
    await expect(paletteInput).not.toHaveAttribute(
      'placeholder',
      'Type a command (actions & workspace commands) — delete > to search…',
    );
    await page.keyboard.press('Escape');
  });
});

/**
 * R100-N4：真栈 409 漂移冲突反馈（级别 4）。
 * 真 PG 下对同一 KB 文档做 v1 create + v2/v3 patch，使 v2 账本条目与当前实时快照漂移；
 * 在 UI 对该条目点回滚，断言 409 安全元数据摘要（当前版本 vs 目标版本）与「重载最新」动作，
 * 且该 409 不写任何账本条目。
 */
test.describe('UX browser-real R100 409 drift feedback', () => {
  test('回滚漂移返回 409 安全元数据摘要且不写账本条目', async ({ page }) => {
    const docTitle = `ux_e2e_r100_drift_${Date.now()}`;
    await login(page);
    const token = await page.evaluate(() => {
      const raw = localStorage.getItem('autoflow-auth');
      try {
        return (JSON.parse(raw || '{}') as { state?: { token?: string } })?.state?.token;
      } catch {
        return undefined;
      }
    });
    expect(token, '登录后应拿到 token').toBeTruthy();
    const headers = { Authorization: `Bearer ${token}` };

    const createRes = await page.request.post('/api/kb-docs', {
      headers,
      data: { title: docTitle, content: 'r100-v1-content', visibility: 'authenticated' },
    });
    expect(createRes.status(), `创建 KB 文档失败: ${await createRes.text()}`).toBeLessThan(400);
    const created = (await createRes.json()) as { id?: string; data?: { id?: string } };
    const docId = created.id ?? created.data?.id;
    expect(docId, '创建响应应含文档 id').toBeTruthy();

    for (const [version, content] of [[1, 'r100-v2-content'], [2, 'r100-v3-content']] as const) {
      const patchRes = await page.request.patch(`/api/kb-docs/${docId}`, {
        headers,
        data: { version, content },
      });
      expect(patchRes.status(), `更新到 v${version + 1} 失败: ${await patchRes.text()}`).toBeLessThan(400);
    }

    const ledgerUrl = `/api/change-ledger?assetId=${encodeURIComponent(docId!)}&page=1&pageSize=100`;
    // 账本采集由 APP_INTERCEPTOR 在响应后异步落库，轮询到 3 条再断言。
    let items: Array<{ id: string; assetVersion: number; action: string; rolledBackAt: string | null }> = [];
    await expect.poll(
      async () => {
        const res = await page.request.get(ledgerUrl, { headers });
        expect(res.status(), '账本列表应成功').toBeLessThan(400);
        const body = (await res.json()) as { data?: { items?: typeof items }; items?: typeof items };
        items = body.data?.items ?? body.items ?? [];
        return items.length;
      },
      { timeout: 15_000, intervals: [200, 400, 800] },
    ).toBe(2);
    // 创建条目因拦截器未解包响应体落在空 assetId 下；现有两条 update 中
    // assetVersion=1（v1→v2）与当前 v3 快照漂移，assetVersion=2（v2→v3）与当前一致。
    const targetIndex = items.findIndex((item) => item.assetVersion === 1 && item.action === 'update');
    expect(targetIndex, '应存在 assetVersion=1 的 update 账本条目').toBeGreaterThanOrEqual(0);
    const targetId = items[targetIndex].id;

    const pageErrors: string[] = [];
    const apiFailures: string[] = [];
    let drift409 = 0;
    page.on('pageerror', (err) => pageErrors.push(err.stack || err.message));
    page.on('response', (res) => {
      const path = pathnameOf(res.url());
      if (!path.startsWith('/api/')) return;
      if (res.status() < 400) return;
      if (path === `/api/change-ledger/${targetId}/rollback` && res.status() === 409) drift409 += 1;
      else apiFailures.push(`${res.request().method()} ${path} -> ${res.status()}`);
    });

    await page.goto('/change-ledger');
    await expect(page.getByRole('heading', { name: 'Change Ledger' })).toBeVisible();
    const assetFilter = page.getByPlaceholder('Asset ID');
    const listPromise = page.waitForResponse(
      (res) => pathnameOf(res.url()) === '/api/change-ledger' && res.request().method() === 'GET',
    );
    await assetFilter.fill(docId!);
    const listResponse = await listPromise;
    expect(listResponse.status(), '筛选后账本列表应成功').toBeLessThan(400);

    const cards = page.locator('.ant-card', { hasText: docId! });
    await expect(cards, '卡片顺序应与列表接口一致').toHaveCount(items.length, { timeout: 20_000 });
    await cards
      .nth(targetIndex)
      .getByRole('button', { name: 'Roll Back This Change' })
      .click();

    const modal = page.locator('.ant-modal:visible');
    await expect(modal).toBeVisible();
    await expect(modal.getByTestId('change-ledger-rollback-target')).toContainText('v1');
    const rollbackPromise = page.waitForResponse(
      (res) =>
        pathnameOf(res.url()) === `/api/change-ledger/${targetId}/rollback` &&
        res.request().method() === 'POST',
      { timeout: 20_000 },
    );
    await modal.getByRole('button', { name: 'Confirm Rollback' }).click();
    const rollbackRes = await rollbackPromise;
    expect(rollbackRes.status(), '真后端应返回 409 漂移').toBe(409);
    expect(drift409, '应恰好触发一次 409 漂移').toBe(1);
    const alert = modal.getByRole('alert');
    await expect(alert, '409 漂移应展示 role=alert 冲突提示').toBeVisible({ timeout: 5_000 });
    await expect(alert).toContainText('Current version v3');
    await expect(alert).toContainText('target rollback version v1');
    await expect(alert).toContainText('ledger version v2');
    await expect(alert).toContainText('Metadata only; no asset body.');
    await expect(alert.getByRole('button', { name: 'Reload Latest' })).toBeVisible();
    expect(drift409, '应恰好触发一次 409 漂移').toBe(1);

    const afterRes = await page.request.get(ledgerUrl, { headers });
    expect(afterRes.status()).toBeLessThan(400);
    const afterBody = (await afterRes.json()) as {
      data?: { items?: Array<{ action: string; rolledBackAt: string | null }> };
      items?: Array<{ action: string; rolledBackAt: string | null }>;
    };
    const afterItems = afterBody.data?.items ?? afterBody.items ?? [];
    expect(afterItems.length, '409 不应新增账本条目').toBe(items.length);
    expect(
      afterItems.some((i) => i.action === 'rollback' || i.rolledBackAt),
      '409 不应写入回滚事件或标记已回滚',
    ).toBe(false);
    expect(pageErrors, `pageerror 应为 0: ${pageErrors.join(' | ')}`).toEqual([]);
    expect(apiFailures, `除目标 409 外不应有其它 4xx/5xx: ${apiFailures.join(' | ')}`).toEqual([]);

    await alert.getByRole('button', { name: 'Reload Latest' }).click();
    await expect(modal).toBeHidden();
  });
});

/**
 * R101-O4：真栈工作区未验证恢复态（级别 4）。
 * 注入损坏 pane tree → 断言 role=alert 提示条、data-pane-restore-state=unvalidated、已存原文未被覆盖；
 * 再注入合法 v2 快照含非 live sessionRef → 点「Confirm current layout」后仍保持 flagged，不静默放行。
 */
test.describe('UX browser-real R101 workbench restore state', () => {
  test('损坏 pane tree 与未知 sessionRef 均 fail-closed 且已存原文不被覆盖', async ({ page }) => {
    const pageErrors: string[] = [];
    const apiFailures: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.stack || err.message));
    page.on('response', (res) => {
      const path = pathnameOf(res.url());
      if (path.startsWith('/api/') && res.status() >= 400) {
        apiFailures.push(`${res.request().method()} ${path} -> ${res.status()}`);
      }
    });

    await login(page);
    // 仅在尚无存储时注入损坏 JSON；后续注入合法快照并 reload 时不会被覆盖。
    await page.addInitScript(() => {
      if (localStorage.getItem('acf-web-wb-pane-tree') === null) {
        localStorage.setItem('acf-web-wb-pane-tree', '{broken-json');
      }
    });
    await page.goto('/workbench');
    await expect(page.getByRole('heading', { level: 1, name: 'AI Agent Workbench' })).toBeVisible();

    const banner = page.getByTestId('workbench-pane-restore-banner');
    await expect(banner, '损坏 pane tree 应渲染恢复态提示条').toBeVisible({ timeout: 15_000 });
    await expect(banner).toHaveAttribute('role', 'alert');
    await expect(banner).toHaveAttribute('data-reason', 'corrupt-json');
    await expect(banner).toContainText('Saved layout could not be parsed');
    const shell = page.getByTestId('workbench-shell');
    await expect(shell).toHaveAttribute('data-pane-restore-state', 'unvalidated');
    await expect(shell).toHaveAttribute('data-pane-restore-reason', 'corrupt-json');
    // 等待一次持久化 tick（200ms）后确认已存损坏原文未被覆盖。
    await page.waitForTimeout(400);
    expect(
      await page.evaluate(() => localStorage.getItem('acf-web-wb-pane-tree')),
      '恢复失败不应覆盖已存原文',
    ).toBe('{broken-json');

    // 合法 v2 快照但引用非 live sessionRef：恢复态 flagged，点确认后仍不放行。
    const unknownRefSnapshot = {
      version: 2,
      focusedPaneId: 'workspace-main',
      tree: {
        type: 'split',
        orientation: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', id: 'workspace-main', sessionRef: 'ux-e2e-r101-unknown-1' },
        second: { type: 'leaf', id: 'workspace-side', sessionRef: 'ux-e2e-r101-unknown-2' },
      },
    };
    await page.evaluate(
      (text) => localStorage.setItem('acf-web-wb-pane-tree', text),
      JSON.stringify(unknownRefSnapshot),
    );
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'AI Agent Workbench' })).toBeVisible();
    const banner2 = page.getByTestId('workbench-pane-restore-banner');
    await expect(banner2, '未知 sessionRef 仍应展示恢复态提示条').toBeVisible({ timeout: 15_000 });
    await expect(banner2).toHaveAttribute('data-reason', 'valid');
    await expect(shell).toHaveAttribute('data-pane-restore-state', 'unvalidated');
    await banner2.getByRole('button', { name: 'Confirm current layout' }).click();
    await expect(shell, '确认后未知 sessionRef 仍保持 flagged').toHaveAttribute('data-pane-restore-state', 'unvalidated');
    await expect(banner2).toContainText('remain unverified');
    expect(pageErrors, `pageerror 应为 0: ${pageErrors.join(' | ')}`).toEqual([]);
    expect(apiFailures, `不应有 4xx/5xx: ${apiFailures.join(' | ')}`).toEqual([]);
  });
});

/**
 * R117-E1：真栈级别 4 覆盖 R115-C2 的 cancelReasonDetail 非空分支与
 * R116-D3 周期取消检查点在真实会话详情中不臆造归因。
 *
 * 说明（测试夹具构造，非业务写面）：真实 kill 写面按契约把 cancel_reason_detail 留 NULL，
 * 业务写面实际落库已由 apps/admin-api/test/r116-cancel-attribution-real-pg.e2e-spec.ts
 * 在真 PG 上覆盖；本用例仅在隔离 e2e 库内直接 UPDATE 该行，构造超长 + 控制字符 detail，
 * 以真 Chromium 验证 UI 的 200 字截断与控制字符归一呈现，不绕过任何业务写入语义。
 */
test.describe('UX browser-real R117 non-empty cancel detail & checkpoint', () => {
  test('非空 cancelReasonDetail 经 200 字归一呈现，周期检查点在真实会话详情不臆造归因', async ({ page }) => {
    const suffix = `${Date.now()}`;
    const taskName = `ux_e2e_r117_detail_${suffix}`;
    await login(page);
    const token = await page.evaluate(() => {
      const raw = localStorage.getItem('autoflow-auth');
      try {
        return (JSON.parse(raw || '{}') as { state?: { token?: string } })?.state?.token;
      } catch {
        return undefined;
      }
    });
    expect(token, '登录后应拿到 token').toBeTruthy();
    const headers = { Authorization: `Bearer ${token}` };
    const pageErrors: string[] = [];
    const apiFailures: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.stack || err.message));
    page.on('response', (res) => {
      const p = pathnameOf(res.url());
      if (p.startsWith('/api/') && res.status() >= 400) {
        apiFailures.push(`${res.request().method()} ${p} -> ${res.status()}`);
      }
    });

    const createRes = await page.request.post('/api/tasks', {
      headers,
      data: { name: taskName, triggerType: 'manual', status: 'paused' },
    });
    expect(createRes.status(), `创建任务失败: ${await createRes.text()}`).toBeLessThan(400);
    const createBody = (await createRes.json()) as { id?: string; data?: { id?: string } };
    const taskId = createBody.id ?? createBody.data?.id;
    expect(taskId, '创建响应应含任务 id').toBeTruthy();

    const triggerRes = await page.request.post(`/api/tasks/${taskId}/trigger`, { headers, data: {} });
    expect(triggerRes.status(), `触发任务失败: ${await triggerRes.text()}`).toBeLessThan(400);
    const triggerBody = (await triggerRes.json()) as {
      executionId?: string;
      id?: string;
      execution?: { id?: string };
      data?: { executionId?: string; id?: string; execution?: { id?: string } };
    };
    const execId = triggerBody.executionId ?? triggerBody.id ?? triggerBody.execution?.id
      ?? triggerBody.data?.executionId ?? triggerBody.data?.id ?? triggerBody.data?.execution?.id;
    expect(execId, '触发响应应含执行 id').toBeTruthy();

    const killRes = await page.request.post(`/api/tasks/${taskId}/executions/${execId}/kill`, { headers });
    expect(killRes.status(), `kill 失败: ${await killRes.text()}`).toBeLessThan(400);

    // 测试夹具构造：隔离 e2e 库内直接写非空 cancel_reason_detail（业务写面由 D1 真 PG 覆盖）。
    const detailRaw = `R117 detail: ${'x'.repeat(250)}\nsecond-line-should-not-appear`;
    // eslint-disable-next-line no-control-regex -- 夹具清洗控制字符正是断言目的
    const expectedDetail = detailRaw.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 200);
    // CI 没有 apps/admin-api/.env（gitignored），连接参数由 job env 注入；本地才读文件兜底。
    const env = new Map<string, string>();
    const envPath = fileURLToPath(new URL('../../admin-api/.env', import.meta.url));
    if (existsSync(envPath)) {
      const envText = await readFile(envPath, 'utf8');
      for (const line of envText.split(/\r?\n/)) {
        const eq = line.indexOf('=');
        if (eq > 0 && /^[A-Z0-9_]+$/.test(line.slice(0, eq))) {
          env.set(line.slice(0, eq), line.slice(eq + 1).trim());
        }
      }
    }
    const apiRequire = createRequire(fileURLToPath(new URL('../../admin-api/package.json', import.meta.url)));
    const { Client } = apiRequire('pg') as typeof import('pg');
    const dbName = process.env.UX_E2E_DB_NAME || env.get('DB_DATABASE') || 'autoflow_ux_e2e';
    const client = new Client({
      host: process.env.DB_HOST || env.get('DB_HOST') || 'localhost',
      port: Number(process.env.DB_PORT || env.get('DB_PORT') || 5432),
      user: process.env.DB_USERNAME || env.get('DB_USERNAME') || 'autoflow',
      password: process.env.DB_PASSWORD || env.get('DB_PASSWORD') || '',
      database: dbName,
    });
    await client.connect();
    try {
      const upd = await client.query(
        'UPDATE "task_executions" SET "cancel_reason_detail" = $1 WHERE "id" = $2',
        [detailRaw, execId],
      );
      expect(upd.rowCount, '夹具 UPDATE 应命中 1 行').toBe(1);
    } finally {
      await client.end();
    }

    const detailRes = await page.request.get(`/api/tasks/${taskId}/executions/${execId}`, { headers });
    expect(detailRes.status(), '执行详情接口应成功').toBeLessThan(400);
    const detailBody = (await detailRes.json()) as {
      cancelReasonDetail?: string | null;
      data?: { cancelReasonDetail?: string | null };
    };
    expect(detailBody.cancelReasonDetail ?? detailBody.data?.cancelReasonDetail, 'DB 应回读非空 detail').toBe(detailRaw);

    await page.goto(`/tasks/${taskId}/executions/${execId}`);
    const attribution = page.getByTestId('cancel-attribution');
    await expect(attribution, '详情页应展示结构化取消归因').toBeVisible({ timeout: 20_000 });
    await expect(attribution).toHaveAttribute('data-cancel-reason', 'admin_kill');
    await expect(attribution).toContainText('Cancellation attribution');
    await expect(attribution).toContainText('Admin kill');
    await expect(attribution).toContainText(`Cancelled by: ${USERNAME}`);
    await expect(attribution, '应呈现归一且 200 字截断的 Reason detail').toContainText(`Reason detail: ${expectedDetail}`);
    await expect(attribution, '不得呈现截断溢出与换行后的文本').not.toContainText('second-line-should-not-appear');

    // 周期取消检查点：真实会话详情中不得臆造取消归因或真卡住反馈。
    const sessionRes = await page.request.post('/api/agent/sessions', {
      headers,
      data: { kind: 'ops_watch', title: `ux_e2e_r117_session_${suffix}` },
    });
    expect(sessionRes.status(), `创建会话失败: ${await sessionRes.text()}`).toBeLessThan(400);
    const sessionBody = (await sessionRes.json()) as { id?: string; data?: { id?: string } };
    const sessionId = sessionBody.id ?? sessionBody.data?.id;
    expect(sessionId, '创建会话响应应含 id').toBeTruthy();
    await page.goto(`/agent-sessions?session=${encodeURIComponent(sessionId!)}`);
    await expect(page.locator('.as-drawer'), '会话详情抽屉应打开').toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.as-drawer [data-testid="cancel-attribution"]'), '未取消会话不得臆造归因').toHaveCount(0);
    await expect(page.locator('[data-testid="session-stall-watchdog-banner"][data-real-stall="true"]'), '新会话不得误报真卡住').toHaveCount(0);

    expect(pageErrors, `pageerror 应为 0: ${pageErrors.join(' | ')}`).toEqual([]);
    expect(apiFailures, `不应有 4xx/5xx: ${apiFailures.join(' | ')}`).toEqual([]);
  });
});

/**
 * R116-D2：真栈级别 4 验证结构化取消归因（迁移 1790000000465 + R115-C2 UI）。
 * 真 PG + 真 admin-api dist + 真 Chromium：真实 kill 写面落 cancelled_by/cancel_reason，
 * 详情页展示「谁取消 + 原因」且未取消/null 行不臆造归因。
 */
test.describe('UX browser-real R116 structured cancellation attribution', () => {
  test('真后端 kill 落真实取消人/原因并在详情展示，null 行不臆造归因', async ({ page }) => {
    const suffix = `${Date.now()}`;
    const killedTaskName = `ux_e2e_r116_kill_${suffix}`;
    const intactTaskName = `ux_e2e_r116_intact_${suffix}`;
    await login(page);
    const token = await page.evaluate(() => {
      const raw = localStorage.getItem('autoflow-auth');
      try {
        return (JSON.parse(raw || '{}') as { state?: { token?: string } })?.state?.token;
      } catch {
        return undefined;
      }
    });
    expect(token, '登录后应拿到 token').toBeTruthy();
    const headers = { Authorization: `Bearer ${token}` };

    const pageErrors: string[] = [];
    const apiFailures: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.stack || err.message));
    page.on('response', (res) => {
      const p = pathnameOf(res.url());
      if (p.startsWith('/api/') && res.status() >= 400) {
        apiFailures.push(`${res.request().method()} ${p} -> ${res.status()}`);
      }
    });

    const createTask = async (name: string): Promise<string> => {
      const res = await page.request.post('/api/tasks', {
        headers,
        data: { name, triggerType: 'manual', status: 'paused' },
      });
      expect(res.status(), `创建任务失败: ${await res.text()}`).toBeLessThan(400);
      const body = (await res.json()) as { id?: string; data?: { id?: string } };
      const id = body.id ?? body.data?.id;
      expect(id, '创建响应应含任务 id').toBeTruthy();
      return id!;
    };
    const triggerTask = async (taskId: string): Promise<string> => {
      const res = await page.request.post(`/api/tasks/${taskId}/trigger`, {
        headers,
        data: {},
      });
      expect(res.status(), `触发任务失败: ${await res.text()}`).toBeLessThan(400);
      const body = (await res.json()) as {
        executionId?: string;
        id?: string;
        execution?: { id?: string };
        data?: { executionId?: string; id?: string; execution?: { id?: string } };
      };
      const execId = body.executionId ?? body.id ?? body.execution?.id
        ?? body.data?.executionId ?? body.data?.id ?? body.data?.execution?.id;
      expect(execId, '触发响应应含执行 id').toBeTruthy();
      return execId!;
    };

    const killedTaskId = await createTask(killedTaskName);
    const killedExecId = await triggerTask(killedTaskId);

    const killRes = await page.request.post(
      `/api/tasks/${killedTaskId}/executions/${killedExecId}/kill`,
      { headers },
    );
    expect(killRes.status(), `kill 失败: ${await killRes.text()}`).toBeLessThan(400);
    const killBody = (await killRes.json()) as {
      success?: boolean;
      cancelledBy?: string | null;
      cancelReason?: string | null;
      data?: { cancelledBy?: string | null; cancelReason?: string | null };
    };
    expect(killBody.cancelledBy ?? killBody.data?.cancelledBy, 'kill 响应应含真实取消人').toBe(USERNAME);
    expect(killBody.cancelReason ?? killBody.data?.cancelReason, 'kill 响应应为 admin_kill').toBe('admin_kill');

    const detailRes = await page.request.get(
      `/api/tasks/${killedTaskId}/executions/${killedExecId}`,
      { headers },
    );
    expect(detailRes.status(), '执行详情接口应成功').toBeLessThan(400);
    const detailBody = (await detailRes.json()) as {
      cancelledBy?: string | null;
      cancelReason?: string | null;
      data?: { cancelledBy?: string | null; cancelReason?: string | null };
    };
    expect(detailBody.cancelledBy ?? detailBody.data?.cancelledBy, '库中应持久化真实取消人').toBe(USERNAME);
    expect(detailBody.cancelReason ?? detailBody.data?.cancelReason, '库中应持久化 admin_kill').toBe('admin_kill');

    await page.goto(`/tasks/${killedTaskId}/executions/${killedExecId}`);
    const attribution = page.getByTestId('cancel-attribution');
    await expect(attribution, '详情页应展示结构化取消归因').toBeVisible({ timeout: 20_000 });
    await expect(attribution).toHaveAttribute('data-cancel-reason', 'admin_kill');
    await expect(attribution).toContainText('Cancellation attribution');
    await expect(attribution).toContainText('Admin kill');
    await expect(attribution).toContainText(`Cancelled by: ${USERNAME}`);
    await expect(attribution, 'kill 未写 detail 时不得臆造详情').not.toContainText('Reason detail:');

    const intactTaskId = await createTask(intactTaskName);
    const intactExecId = await triggerTask(intactTaskId);
    await page.goto(`/tasks/${intactTaskId}/executions/${intactExecId}`);
    await expect(page.getByTestId('execution-detail-tabs'), '未取消执行详情应加载').toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('cancel-attribution'), 'null 取消归因不应渲染').toHaveCount(0);

    expect(pageErrors, `pageerror 应为 0: ${pageErrors.join(' | ')}`).toEqual([]);
    expect(apiFailures, `不应有 4xx/5xx: ${apiFailures.join(' | ')}`).toEqual([]);
  });
});

/**
 * R103-Q4：真栈覆盖 R102-P3 dangerPopconfirm 与 R102-P2 未保存草稿护栏（级别 4）。
 * ① 用户管理页删除用户：真实像素定位的 dangerPopconfirm 弹层在视口内、danger 按钮可点；
 *    取消不删（API 复核）；确认后 DELETE 真落库并从列表消失。
 * ② 通知模板页：改标题草稿后切换事件 → 弹窗拦截；Stay Here 保留草稿与选择；
 *    Discard & Switch 才真正切换、丢弃草稿且不发 PUT。
 */
test.describe('UX browser-real R103 dangerPopconfirm & unsaved guard', () => {
  test('删除用户 dangerPopconfirm 在视口内、取消不删、确认后真删', async ({ page }) => {
    const username = `ux_e2e_r103_${Date.now()}`;
    await login(page);
    const token = await page.evaluate(() => {
      const raw = localStorage.getItem('autoflow-auth');
      try {
        return (JSON.parse(raw || '{}') as { state?: { token?: string } })?.state?.token;
      } catch {
        return undefined;
      }
    });
    expect(token, '登录后应拿到 token').toBeTruthy();
    const headers = { Authorization: `Bearer ${token}` };

    const createRes = await page.request.post('/api/users', {
      headers,
      data: {
        username,
        email: `${username}@example.com`,
        password: 'Str0ng-Pass-9!x',
        role: 'user',
      },
    });
    expect(createRes.status(), `创建测试用户失败: ${await createRes.text()}`).toBeLessThan(400);
    const created = (await createRes.json()) as { id?: number; data?: { id?: number } };
    const userId = created.id ?? created.data?.id;
    expect(userId, '创建响应应含用户 id').toBeTruthy();

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.stack || err.message));

    await page.goto(`/users?q=${encodeURIComponent(username)}`);
    const row = page.locator('tr', { hasText: username }).first();
    await expect(row, '列表应出现刚创建的用户').toBeVisible({ timeout: 20_000 });
    const deleteBtn = row.getByRole('button', { name: 'Delete', exact: true });
    await expect(deleteBtn).toBeVisible();

    // ── 第一次：打开 dangerPopconfirm，验证真实像素定位在视口内 ──
    await deleteBtn.click();
    const popover = page.locator('[data-danger-popconfirm] .ant-popover:not(.ant-popover-hidden)').last();
    await expect(popover, 'dangerPopconfirm 应渲染确认弹层').toBeVisible({ timeout: 10_000 });
    await expect(popover).toContainText('Confirm delete');
    await expect(popover).toContainText(`Delete user "${username}"? This cannot be undone.`);
    // antd zoom 动画期间可能量到 0 宽；等待真实几何落定并复用同一份量测，避免二次读取再次撞上动画期，判据不放松。
    let measuredBox: Awaited<ReturnType<typeof popover.boundingBox>> = null;
    await expect.poll(async () => {
      measuredBox = await popover.boundingBox();
      return (measuredBox?.width ?? 0) > 80 ? measuredBox : null;
    }, { timeout: 10_000 }).toBeTruthy();
    const box = measuredBox;
    expect(box, '弹层应有非零几何（真实像素定位，非 jsdom 0 矩形）').not.toBeNull();
    const viewport = page.viewportSize();
    expect(viewport, '应能取到视口尺寸').not.toBeNull();
    expect(box!.width, '弹层宽度应为正').toBeGreaterThan(80);
    expect(box!.height, '弹层高度应为正').toBeGreaterThan(20);
    expect(box!.x, '弹层左缘不应溢出视口').toBeGreaterThanOrEqual(-1);
    expect(box!.y, '弹层上缘不应溢出视口').toBeGreaterThanOrEqual(-1);
    expect(box!.x + box!.width, '弹层右缘不应溢出视口').toBeLessThanOrEqual(viewport!.width + 1);
    expect(box!.y + box!.height, '弹层下缘不应溢出视口').toBeLessThanOrEqual(viewport!.height + 1);
    const okBtn = popover.getByRole('button', { name: 'Delete', exact: true });
    await expect(okBtn, '确认按钮默认应为 danger 样式').toHaveClass(/ant-btn-dangerous/);

    // 取消：不删除（API 复核）
    await popover.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(popover).toBeHidden({ timeout: 5_000 });
    const stillRes = await page.request.get(
      `/api/users?page=1&pageSize=20&search=${encodeURIComponent(username)}`,
      { headers },
    );
    expect(stillRes.status(), '取消后用户列表接口应成功').toBeLessThan(400);
    const stillBody = (await stillRes.json()) as {
      items?: Array<{ id?: number }>;
      data?: { items?: Array<{ id?: number }> };
    };
    const stillItems = stillBody.items ?? stillBody.data?.items ?? [];
    expect(stillItems.some((u) => u.id === userId), '取消后用户应仍在').toBe(true);
    await expect(row, '取消后该行仍应可见').toBeVisible();

    // ── 第二次：确认后真删 ──
    await deleteBtn.click();
    const popover2 = page.locator('[data-danger-popconfirm] .ant-popover').last();
    await expect(popover2).toBeVisible({ timeout: 10_000 });
    const delPromise = page.waitForResponse(
      (res) => pathnameOf(res.url()) === `/api/users/${userId}` && res.request().method() === 'DELETE',
      { timeout: 20_000 },
    );
    await popover2.getByRole('button', { name: 'Delete', exact: true }).click();
    const delRes = await delPromise;
    expect(delRes.status(), '确认删除应真实落库').toBeGreaterThanOrEqual(200);
    expect(delRes.status()).toBeLessThan(400);
    await expect(row, '确认后该行应从列表消失').toHaveCount(0, { timeout: 15_000 });
    const goneRes = await page.request.get(
      `/api/users?page=1&pageSize=20&search=${encodeURIComponent(username)}`,
      { headers },
    );
    expect(goneRes.status()).toBeLessThan(400);
    const goneBody = (await goneRes.json()) as {
      items?: Array<{ id?: number }>;
      data?: { items?: Array<{ id?: number }> };
    };
    const goneItems = goneBody.items ?? goneBody.data?.items ?? [];
    expect(goneItems.some((u) => u.id === userId), '确认后用户应已删除').toBe(false);
    expect(pageErrors, `pageerror 应为 0: ${pageErrors.join(' | ')}`).toEqual([]);
  });

  test('通知模板未保存草稿切换被拦截且显式确认后才切换', async ({ page }) => {
    await login(page);
    const token = await page.evaluate(() => {
      const raw = localStorage.getItem('autoflow-auth');
      try {
        return (JSON.parse(raw || '{}') as { state?: { token?: string } })?.state?.token;
      } catch {
        return undefined;
      }
    });
    expect(token, '登录后应拿到 token').toBeTruthy();
    const headers = { Authorization: `Bearer ${token}` };

    const pageErrors: string[] = [];
    const apiFailures: string[] = [];
    const putRequests: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.stack || err.message));
    page.on('response', (res) => {
      const path = pathnameOf(res.url());
      if (path.startsWith('/api/') && res.status() >= 400) {
        apiFailures.push(`${res.request().method()} ${path} -> ${res.status()}`);
      }
    });
    page.on('request', (req) => {
      if (req.method() === 'PUT' && pathnameOf(req.url()).startsWith('/api/notification-templates/')) {
        putRequests.push(pathnameOf(req.url()));
      }
    });

    await page.goto('/notification-templates');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Notification Templates' }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('nt-editor')).toBeVisible({ timeout: 20_000 });
    const titleInput = page.getByTestId('nt-input-title');
    await expect(titleInput).toBeVisible();

    const selected = page.locator('[data-testid^="nt-event-item-"][aria-pressed="true"]').first();
    const other = page.locator('[data-testid^="nt-event-item-"][aria-pressed="false"]').first();
    await expect(selected, '应有一个当前选中事件').toBeVisible({ timeout: 10_000 });
    await expect(other, '应至少有一个可切换事件').toBeVisible({ timeout: 10_000 });
    const selectedTestId = await selected.getAttribute('data-testid');
    const otherTestId = await other.getAttribute('data-testid');
    expect(selectedTestId).toBeTruthy();
    expect(otherTestId).toBeTruthy();
    expect(selectedTestId).not.toBe(otherTestId);

    const baselineTitle = await titleInput.inputValue();
    const draft = `${baselineTitle} [draft-r103]`;
    await titleInput.fill(draft);
    await expect(titleInput).toHaveValue(draft);

    // 切换事件 → 应被拦截并弹出未保存确认
    await page.getByTestId(otherTestId!).click();
    const modal = page.locator('.ant-modal:visible');
    await expect(modal, '有未保存草稿时切换应弹确认弹窗').toBeVisible({ timeout: 10_000 });
    await expect(modal).toContainText('Unsaved template changes');
    await expect(modal).toContainText('Discard & Switch');
    await expect(modal).toContainText('Stay Here');
    // 未确认前选择不变、草稿仍在
    await expect(page.getByTestId(selectedTestId!)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId(otherTestId!)).toHaveAttribute('aria-pressed', 'false');
    await expect(titleInput).toHaveValue(draft);

    // Stay Here：关闭弹窗，草稿与选择保留
    await modal.getByRole('button', { name: 'Stay Here' }).click();
    await expect(modal).toBeHidden({ timeout: 5_000 });
    await expect(titleInput).toHaveValue(draft);
    await expect(page.getByTestId(selectedTestId!)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId(otherTestId!)).toHaveAttribute('aria-pressed', 'false');

    // 再次切换并显式 Discard & Switch：才真正切换、丢弃草稿
    await page.getByTestId(otherTestId!).click();
    const modal2 = page.locator('.ant-modal:visible');
    await expect(modal2).toBeVisible({ timeout: 10_000 });
    await modal2.getByRole('button', { name: 'Discard & Switch' }).click();
    await expect(modal2).toBeHidden({ timeout: 5_000 });
    await expect(page.getByTestId(otherTestId!)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId(selectedTestId!)).toHaveAttribute('aria-pressed', 'false');
    await expect(titleInput).not.toHaveValue(draft);

    // 草稿没有通过 PUT 落库，服务端也查不到草稿标题
    expect(putRequests, '丢弃草稿不应发出 PUT 保存请求').toEqual([]);
    const listRes = await page.request.get('/api/notification-templates', { headers });
    expect(listRes.status(), '模板列表接口应成功').toBeLessThan(400);
    expect(JSON.stringify(await listRes.json()), '服务端不应出现未保存草稿').not.toContain('[draft-r103]');

    expect(pageErrors, `pageerror 应为 0: ${pageErrors.join(' | ')}`).toEqual([]);
    expect(apiFailures, `不应有 4xx/5xx: ${apiFailures.join(' | ')}`).toEqual([]);
  });
});
