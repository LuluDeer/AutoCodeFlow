// UI-09 真机走查：375×812 视口下 Dashboard / 执行详情 无横向溢出、关键内容可达。
//
// 收编注记（NETOPT-DEBT，d9c859e7，更正 2026-10-01 存档注记的失真叙述）：
//  1. 本文件自仓库根等价迁入 apps/admin-web/e2e/legacy/（内容零变更；CJS require
//     由 legacy/package.json 的 {"type":"commonjs"} 隔离）。早期注记写「CI 仍指向
//     根级路径」已失真——根级 playwright.e2e.config.js 的 testDir 现精确圈定
//     legacy/，CI e2e-full / e2e-full-windows 两个 job 跑的就是本文件，**是活跃
//     跑面而非存档**。
//  2. 与 apps/admin-web/e2e/e2e-ui09-mobile.spec.js（ESM 权威版，走 admin-web 的
//     playwright.config.ts）同名不同源、口径互补：权威版覆盖 TaskFormPage 提交链路，
//     本文件覆盖 Dashboard / 执行详情的 375px 溢出走查，二者不重复。
//  3. 仍请勿在本文件继续新增用例（新面进权威套件）。
//
// 背景：UI-09 表格三页半场（3351eb9）+ Dashboard/ExecutionDetail 补齐半场（007）此前
// 仅有 jsdom 断言，缺「真实浏览器 375px」走查；本 spec 挂在 e2e-full.sh 的同一栈上跑：
//   bash scripts/e2e-full.sh e2e-full.spec.js e2e-ui09-mobile.spec.js
const { test, expect } = require('@playwright/test');

// BASE 同 API 一样可被 E2E_BASE_URL 覆盖（e2e-full.sh 起在非默认端口时；
// 此前 BASE 硬编码与下一行 E2E_API_BASE 的可覆盖承诺不一致）。
const BASE = process.env.E2E_BASE_URL || 'http://localhost:5176';
const API = process.env.E2E_API_BASE || 'http://localhost:3105';
const USER = 'admin';
const PASS = 'admin123';

test.use({ viewport: { width: 375, height: 812 } });

// ── 登录辅助（与 e2e-full.spec.js 同口径：真栈强断言 + 平台无关等待）────────
// Windows runner 实测 waitForURL/waitForFunction 可能因 headless 导航事件/rAF
// 异常而假超时。改为显式断言登录响应 2xx+双 token，并用 Node 侧 expect.poll
// 轮询真实 URL/localStorage；原有用例语义（375px 走查）完全不变。
async function assertLoginResponse(resp, who) {
  expect([200, 201], `${who}: /api/auth/login 必须 2xx，实际 ${resp.status()}`).toContain(resp.status());
  const body = await resp.json();
  const tokens = body && typeof body === 'object' && body.data ? body.data : body;
  expect(tokens?.accessToken, `${who}: 登录响应必须含 accessToken`).toBeTruthy();
  expect(tokens?.refreshToken, `${who}: 登录响应必须含 refreshToken`).toBeTruthy();
}

async function waitForLoginSession(page, who) {
  try {
    await expect.poll(async () => {
      const state = await page.evaluate(() => {
        let tokenLen = 0;
        try {
          const token = JSON.parse(localStorage.getItem('autoflow-auth') || '{}')?.state?.token;
          tokenLen = typeof token === 'string' ? token.length : 0;
        } catch { /* persisted 载荷损坏按未登录处理，不放行 */ }
        return { leftLogin: !location.pathname.includes('/login'), tokenLen };
      });
      return state.leftLogin && state.tokenLen > 20;
    }, {
      timeout: 20000,
      intervals: [100, 250, 500, 1000],
      message: `${who}: 登录后必须离开 /login 且 localStorage(autoflow-auth) 落盘 accessToken`,
    }).toBe(true);
  } catch (err) {
    const snapshot = await page.evaluate(() => ({
      url: location.href,
      alerts: Array.from(document.querySelectorAll('[role="alert"]'))
        .map((n) => (n.textContent || '').trim()).filter(Boolean).slice(0, 3),
      body: (document.body.innerText || '').slice(0, 400),
      persisted: (localStorage.getItem('autoflow-auth') || '').slice(0, 100),
    })).catch(() => ({ error: 'page.evaluate 失败' }));
    throw new Error(
      `${who}: 登录态未建立（URL/token 未同时满足）\n  snapshot=${JSON.stringify(snapshot)}\n  cause=${String(err)}`,
    );
  }
}

async function login(page) {
  await page.goto(`${BASE}/login`);
  await page
    .locator('input[id*="username"], input[placeholder*="用户名"], input[name="username"]')
    .first()
    .fill(USER);
  await page.locator('input[type="password"]').first().fill(PASS);
  const loginResp = page.waitForResponse(
    (r) => /\/api\/auth\/login(?:[?#]|$)/.test(r.url()) && r.request().method() === 'POST',
    { timeout: 20000 },
  );
  await page.getByRole('button', { name: /登\s*录/ }).first().click();
  await assertLoginResponse(await loginResp, 'ui09-login');
  await waitForLoginSession(page, 'ui09-login');
}

/** 375px 下不得出现横向溢出（文档/body 宽度不得超过视口；+1px 容差抗亚像素） */
async function assertNoHorizontalOverflow(page, label) {
  const box = await page.evaluate(() => ({
    doc: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    win: window.innerWidth,
  }));
  expect(box.win).toBeLessThanOrEqual(376);
  expect(box.doc, `${label}：documentElement 横向溢出（${box.doc} > ${box.win}）`).toBeLessThanOrEqual(box.win + 1);
  expect(box.body, `${label}：body 横向溢出（${box.body} > ${box.win}）`).toBeLessThanOrEqual(box.win + 1);
}

/** 取一条真实执行 id：优先 API（两个候选路径，任一可用即可） */
async function firstExecutionId(request) {
  const loginResp = await request.post(`${API}/api/auth/login`, { data: { username: USER, password: PASS } });
  const token = (await loginResp.json()).data?.accessToken;
  if (!token) return null;
  for (const path of ['/api/task-executions?page=1&pageSize=1', '/api/executions?page=1&pageSize=1']) {
    try {
      const r = await request.get(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok()) continue;
      const item = (await r.json()).data?.items?.[0];
      if (item?.id) return item.id;
    } catch {
      /* try next */
    }
  }
  return null;
}

/** 库中无执行时，API 造一条最小 glue 任务并触发，轮询到终态后返回执行 id */
async function seedExecution(request) {
  const loginResp = await request.post(`${API}/api/auth/login`, { data: { username: USER, password: PASS } });
  const token = (await loginResp.json()).data?.accessToken;
  if (!token) return null;
  const createResp = await request.post(`${API}/api/tasks`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      name: `ui09-mobile-exec-seed-${Date.now()}`,
      triggerType: 'manual',
      runtime: 'node',
      entrypoint: 'index.js',
      glueLanguage: 'javascript',
      glueSource: "console.log('ui09 mobile walkthrough');",
    },
  });
  const task = (await createResp.json()).data;
  if (!task?.id) return null;
  const triggerResp = await request.post(`${API}/api/tasks/${task.id}/trigger`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {},
  });
  if (!triggerResp.ok()) return null;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const r = await request.get(`${API}/api/tasks/${task.id}/executions?page=1&pageSize=5`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const item = (await r.json()).data?.items?.[0];
    if (item?.id && ['success', 'failed', 'timeout', 'killed', 'cancelled'].includes(item.status)) return item.id;
    await new Promise((res) => setTimeout(res, 1000));
  }
  return null;
}

test.describe('UI-09 移动端真机走查（375×812）', () => {
  test('45. Dashboard 在 375px 无横向溢出且 KPI 区可见', async ({ page }) => {
    await login(page);
    await page.goto(`${BASE}/dashboard`);
    // 首页已重定向 /workbench；运行监控/KPI 区现默认挂载可见（折叠 Toggle 已移除）。
    // 直接按稳定类名（ui09-kpi-stat，zh/en 通用）断言 KPI 区可见，不再依赖中文词条或折叠钩子。
    await expect(page.locator('.ui09-kpi-stat').first()).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(1200);
    await assertNoHorizontalOverflow(page, 'Dashboard 375px');
    console.log('  ✓ Dashboard 375px 无横向溢出');
  });

  test('46. 执行详情在 375px 无横向溢出', async ({ page, request }) => {
    let id = await firstExecutionId(request);
    if (!id) {
      id = await seedExecution(request);
      console.log(id ? `  · 库无执行，API seed 得 execution ${id}` : '  · seed 失败');
    }
    test.skip(!id, '通过 API seed 执行失败（任务创建/触发/终态任一步未就绪），跳过执行详情走查');
    await login(page);
    await page.goto(`${BASE}/executions/${id}`);
    await page.waitForTimeout(1500);
    await assertNoHorizontalOverflow(page, '执行详情 375px');
    console.log(`  ✓ 执行详情 ${id} 375px 无横向溢出`);
  });
});
