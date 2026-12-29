import { expect, test, type Request, type Route } from '@playwright/test';
import { createWebApiHandler, USER } from '../../../scripts/ui-audit/fixtures.mjs';

const CREATE_PATH = '/api/agent/ephemeral/sessions';
const MESSAGE_PATH = /^\/api\/agent\/ephemeral\/sessions\/([^/]+)\/messages$/;
const PERSISTENT_SESSION_PATH = /^\/api\/(?:workbench\/(?:chat-sessions|sessions)|agent\/sessions)(?:\/|$)/;
const OLD_TOKEN = 'fixture-ephemeral-pre-reset';
const NEW_TOKEN = 'fixture-ephemeral-post-reset';
const OLD_PROMPT = 'First prompt for the abandoned conversation';
const NEW_PROMPT = 'First prompt for the replacement conversation';
const OLD_TITLE = 'Abandoned incognito session';
const NEW_TITLE = 'Replacement incognito session';
const OLD_REPLY = 'Old assistant reply must never appear';
const NEW_REPLY = 'New assistant reply belongs to the replacement';

function reply(route: Route, data: unknown) {
  return route.fulfill({ json: { code: 0, message: 'ok', data } });
}

test.use({ locale: 'zh-CN', serviceWorkers: 'block' });

test('旧无痕会话仍在创建时，新建会话可立即提交且迟到响应不会接管', async ({ baseURL, context, page }) => {
  const origin = new URL(baseURL ?? 'http://localhost:5176');
  expect(['localhost', '127.0.0.1', '[::1]'], '只允许从本地 preview 加载页面').toContain(origin.hostname);
  const stubApi = createWebApiHandler({ activeSession: false });
  const creates: Array<{ body: unknown; beforeOldRelease: boolean }> = [];
  const messages: Array<{ token: string; body: unknown; beforeOldRelease: boolean }> = [];
  const persistentWrites: string[] = [];
  const pageErrors: string[] = [];
  let oldReleased = false;
  let releaseOld!: () => void;
  const oldGate = new Promise<void>((resolve) => { releaseOld = resolve; });
  let seeOld!: (request: Request) => void;
  const oldIntercepted = new Promise<Request>((resolve) => { seeOld = resolve; });

  const now = Date.now();
  const expiresAt = new Date(now + 60 * 60_000).toISOString();
  const session = (token: string, title: string) => ({
    token, title, expiresAt, ttlMinutes: 60, turnCount: 0,
    zeroPersistence: true, memoryExtractionDisabled: true,
  });
  const turn = (seq: number, role: 'user' | 'assistant', content: unknown) => ({
    seq, role, content, createdAt: new Date(now).toISOString(),
  });

  page.on('pageerror', (error) => pageErrors.push(error.message));
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.route('**/*', async (route) => {
    const request = route.request();
    const { origin: requestOrigin, pathname } = new URL(request.url());
    const method = request.method();
    if (requestOrigin !== origin.origin) return route.abort();

    if (method === 'GET' && pathname === '/api/ai-defaults/me/workbench-prefs') {
      return reply(route, { userId: USER.id, ephemeralByDefault: true, pinnedPresetIds: [], defaultSamplingParams: {}, updatedAt: null });
    }
    if (method === 'POST' && pathname === CREATE_PATH) {
      const first = creates.length === 0;
      creates.push({ body: request.postDataJSON(), beforeOldRelease: !oldReleased });
      if (first) {
        seeOld(request);
        await oldGate;
        return reply(route, session(OLD_TOKEN, OLD_TITLE));
      }
      return reply(route, session(NEW_TOKEN, NEW_TITLE));
    }
    const token = MESSAGE_PATH.exec(pathname)?.[1];
    if (method === 'POST' && token) {
      const body = request.postDataJSON() as { content?: unknown } | null;
      messages.push({ token, body, beforeOldRelease: !oldReleased });
      return reply(route, {
        token, expiresAt,
        userTurn: turn(1, 'user', body?.content),
        assistantTurn: turn(2, 'assistant', token === OLD_TOKEN ? OLD_REPLY : NEW_REPLY),
      });
    }
    if (method === 'POST' && PERSISTENT_SESSION_PATH.test(pathname)) {
      persistentWrites.push(pathname);
      return route.abort();
    }
    if (pathname.startsWith('/api/')) return stubApi(route);
    if (pathname === '/api') return route.abort();
    // 仅允许 preview 提供页面与静态资源；未识别的传输一律不上网。
    if (method !== 'GET' || ['fetch', 'xhr', 'eventsource'].includes(request.resourceType())) return route.abort();
    return route.continue();
  });
  await context.addInitScript(({ user, appOrigin }) => {
    if (location.origin !== appOrigin) return;
    localStorage.setItem('autoflow-lang', 'zh');
    localStorage.setItem('autoflow-auth', JSON.stringify({
      state: { user, token: 'fixture-access', refreshToken: 'fixture-refresh' }, version: 0,
    }));
  }, { user: USER, appOrigin: origin.origin });

  const input = page.getByRole('textbox', { name: '输入你的目标…', exact: true });
  const send = page.getByRole('button', { name: '发送', exact: true });
  const timeline = page.getByTestId('workbench-ephemeral-timeline');
  const turns = timeline.getByTestId('workbench-ephemeral-turn');
  const newTitle = page.getByRole('heading', { name: NEW_TITLE, exact: true });
  const oldTitle = page.getByRole('heading', { name: OLD_TITLE, exact: true });
  const expectReplacementTimeline = async () => {
    await expect(newTitle).toBeVisible();
    await expect(oldTitle).toHaveCount(0);
    await expect(turns).toHaveCount(2);
    await expect(turns.nth(0)).toHaveAttribute('data-role', 'user');
    await expect(turns.nth(0).getByText(NEW_PROMPT, { exact: true })).toBeVisible();
    await expect(turns.nth(1)).toHaveAttribute('data-role', 'assistant');
    await expect(turns.nth(1).getByText(NEW_REPLY, { exact: true })).toBeVisible();
    await expect(input).toHaveValue('');
    await expect(input).toBeEditable();
  };
  const expectRequestLog = () => {
    expect(creates).toEqual([
      { body: { title: OLD_PROMPT }, beforeOldRelease: true },
      { body: { title: NEW_PROMPT }, beforeOldRelease: true },
    ]);
    expect(messages).toEqual([{ token: NEW_TOKEN, body: { content: NEW_PROMPT }, beforeOldRelease: true }]);
    expect(persistentWrites).toEqual([]);
  };

  try {
    await page.goto(new URL('/workbench', origin).href);
    await expect(input).toBeEditable();
    await expect(page.getByTestId('workbench-empty-ephemeral-strip')).toHaveAttribute('data-ephemeral-default', 'true');
    // 捕获短暂闪现的旧会话，而不只检查最后一张 DOM 快照。
    const staleTimeline = await page.evaluateHandle(({ oldPrompt, oldReply, oldTitle }) => {
      const observed = new Set<string>();
      const inspect = () => {
        for (const el of document.querySelectorAll('[data-testid="workbench-ephemeral-turn"], h2')) {
          const text = el.textContent ?? '';
          if ([oldPrompt, oldReply, oldTitle].some((marker) => text.includes(marker))) observed.add(text);
        }
      };
      const observer = new MutationObserver(inspect);
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      return { observed, observer };
    }, { oldPrompt: OLD_PROMPT, oldReply: OLD_REPLY, oldTitle: OLD_TITLE });

    const oldRequest = await test.step('首发请求已被拦住，尚未收到旧会话响应', async () => {
      await input.fill(OLD_PROMPT);
      await send.click();
      const request = await oldIntercepted;
      await expect(input).toBeDisabled();
      expect(creates).toEqual([{ body: { title: OLD_PROMPT }, beforeOldRelease: true }]);
      expect(messages).toEqual([]);
      await expect(timeline).toHaveCount(0);
      return request;
    });

    await test.step('点击真实新建入口，并在旧请求挂起时通过发送按钮提交', async () => {
      await page.getByRole('button', { name: '新建会话', exact: true }).click();
      await expect(input).toHaveValue('');
      await expect(input).toBeEditable();
      await input.fill(NEW_PROMPT);
      await expect(send).toBeEnabled();
      await send.click();
      await expectReplacementTimeline();
      expectRequestLog();
    });

    await test.step('完成旧创建请求后，新会话标题和时间线仍不变', async () => {
      const oldFinished = page.waitForEvent('requestfinished', { predicate: (request) => request === oldRequest });
      oldReleased = true;
      releaseOld();
      const response = await (await oldFinished).response();
      expect(response?.ok()).toBe(true);
      expect(await response?.json()).toMatchObject({ data: { token: OLD_TOKEN, title: OLD_TITLE } });

      // requestfinished 确认网络请求结束；跨一个渲染周期，给迟到回调造成的提交机会。
      await page.evaluate(() => new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }));
      await expectReplacementTimeline();
      expectRequestLog();
      expect(await staleTimeline.evaluate(({ observed, observer }) => {
        observer.disconnect();
        return [...observed];
      })).toEqual([]);
      expect(pageErrors).toEqual([]);
    });
  } finally {
    releaseOld();
  }
});
