import { test, expect, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';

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
