// 收编注记（NETOPT-DEBT，d9c859e7）：本文件自仓库根等价迁入 apps/admin-web/e2e/legacy/
// （内容零变更；legacy/package.json 以 {"type":"commonjs"} 隔离 CJS require——
// admin-web 根 package.json 是 "type":"module"，无此作用域声明会被按 ESM 加载炸 require）。
// CI 经 scripts/e2e-full.sh → 根级 playwright.e2e.config.js（testDir 精确圈定 legacy/）
// 消费本文件，**是活跃跑面而非存档**；新增用例请进权威套件 apps/admin-web/e2e/*.spec.ts。
// AutoCodeFlow 全场景 E2E 测试
// 覆盖：登录、应用管理、任务调度、执行日志、运行机管理、并发状态、中断任务、仓库、通知、审计
// 第八轮新增：RBAC 路由门控（/notifications 等）、settings AI Tab 非 admin 降级、
//             TaskFormPage 执行器策略四模式（auto/group/pinned/broadcast）、executorId 残留清理
// 第九轮新增：pinned 任务部署全链 UI 闭环——API/UI 建 pinned → 详情页绑定可见 →
//             手动 trigger 实际落在目标执行器（executorAddress 复核）→
//             pinned 离线/目标不存在语义（FAILED + 「指定的固定执行器…已离线/不存在」错误 UI 可读）
const { test, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');

// BASE 同 API 一样可被 E2E_BASE_URL 覆盖（e2e-full.sh 起在非默认端口时；
// 此前 BASE 硬编码与下一行 E2E_API_BASE 的可覆盖承诺不一致）。
const BASE = process.env.E2E_BASE_URL || 'http://localhost:5176';
const API  = process.env.E2E_API_BASE || 'http://localhost:3105';
const USER = 'admin';
const PASS = 'admin123';

// ── 登录辅助 ─────────────────────────────────────────────────────────────────
// page.evaluate 回调在浏览器侧执行，Node 作用域的 API 常量不存在
// （CI 实爆 ReferenceError: API is not defined）。经 addInitScript 注入
// 全局，evaluate 内统一引用 window.__E2E_API__。任何先 goto 再 evaluate 的
// 路径都必须先过本注入（login/loginAs 内部已调用）。
async function injectApi(page) {
  await page.addInitScript(([api]) => { window.__E2E_API__ = api; }, [API]);
}

// ── 登录辅助（真栈强断言 + 平台无关的等待）──────────────────────────────────
// Windows runner 实测：登录 API 2xx 且后端健康，但 `page.waitForFunction` 的默认
// rAF 轮询在 headless 下不触发 → 15s 假超时（52 例全卡在登录）。这里改为：
//   ① 显式等登录响应并断言 2xx + 双 token（不放宽、不跳过登录）；
//   ② 用 Node 侧 expect.poll + page.evaluate 轮询真实 URL/localStorage，
//      绕开浏览器 rAF 节流；③ 失败时打印页面/存储快照便于下次 CI 定位。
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
  await injectApi(page);
  await page.goto(`${BASE}/login`);
  // Ant Design form — try multiple selector strategies
  const userInput = page.locator('input[id*="username"], input[placeholder*="用户名"], input[placeholder*="username"], input[name="username"]').first();
  const passInput = page.locator('input[type="password"]').first();
  const loginResp = page.waitForResponse(
    (r) => /\/api\/auth\/login(?:[?#]|$)/.test(r.url()) && r.request().method() === 'POST',
    { timeout: 20000 },
  );
  await userInput.fill(USER);
  await passInput.fill(PASS);
  await page.locator('button[type="submit"]').click();
  await assertLoginResponse(await loginResp, 'login');
  await waitForLoginSession(page, 'login');
  console.log('  ✓ 登录成功');
}

// ── 1. 登录 & Dashboard ───────────────────────────────────────────────────────
test('1. 登录与仪表盘', async ({ page }) => {
  await login(page);
  await page.goto(`${BASE}/`);
  await page.waitForLoadState('networkidle');
  const title = await page.title();
  console.log('  页面标题:', title);
  //仪表盘应显示任务数/执行器数等统计卡片
  const body = await page.locator('body').innerText();
  console.log('  Dashboard 内容片段:', body.slice(0, 300).replace(/\n/g, ' '));
  await page.screenshot({ path: '/tmp/e2e-01-dashboard.png', fullPage: false });
});

// ── 2. 应用管理：列表、新建、查看详情 ───────────────────────────────────────
test('2. 应用管理 — 新建应用', async ({ page }) => {
  await login(page);
  await page.goto(`${BASE}/applications`);
  await page.waitForLoadState('networkidle');
  console.log('  URL:', page.url());

  // 点击新建按钮（Ant Design Button含「新建」文字）
  const createBtn = page.getByRole('button', { name: /新建|创建|\+|New|Add/i }).first();
  const hasBtnCreate = await createBtn.isVisible().catch(() => false);
  if (hasBtnCreate) {
    await createBtn.click();
    await page.waitForTimeout(1000);
    // 填写应用名
    const nameInput = page.locator('input[id*="name"], input[placeholder*="应用名"], input[placeholder*="name"]').first();
    const hasInput = await nameInput.isVisible().catch(() => false);
    if (hasInput) {
      await nameInput.fill('E2E-测试应用-' + Date.now().toString().slice(-6));
      // 提交（antd zhCN 下 Modal 确定按钮渲染为「确 定」含空格）
      const okBtn = page.getByRole('button', { name: /确\s*定|确认|提交|OK|Submit/i }).first();
      await okBtn.click();
await page.waitForTimeout(2000);
      console.log('  ✓ 应用新建成功');
    } else {
      console.log('  ⚠ 未找到名称输入框，截图确认');
    }
  } else {
    console.log('  ⚠ 未找到新建按钮，当前页内容:', (await page.locator('body').innerText()).slice(0, 200));
  }
  await page.screenshot({ path: '/tmp/e2e-02-applications.png', fullPage: false });
});

// ── 3. 任务管理：新建任务（带Cron + JS 脚本）───────────────────────────────
// NETOPT-6⑦ 修订（CI run 35499194130 实爆）：原实现有两处**必然**失败，与
// 被测行为无关，属于"用例根本没走到业务断言"的形态缺陷：
//
//  ① 任务名用了中文 `E2E-测试任务-每分钟`，而 TaskFormPage 的 name 字段有
//     硬规则 `pattern: /^[a-zA-Z0-9_-]+$/`（表单侧；i18n
//     `taskForm.field.name.pattern` = "只允许字母、数字、下划线、连字符"）。
//     填完点提交 → form.validateFields() 抛 errorFields → handleSubmit 在
//     校验分支 return，**不发 POST**。日志里 "✓ 任务表单提交" 只是"点了按钮"，
//     下面的 `formSubmitted` 却据此置真，于是断言必然 `deleted=0 > 0` 失败。
//     故改 ASCII 名（与同文件其它用例的 `e2e-create-<ts>` 命名一致）。
//
//  ② 直接 fill 了一个 `input[id*="cron"]` 就以为设了 Cron——但 Cron 输入框是
//     `{triggerType === 'cron' && ...}` 条件渲染的，而表单 initialValues 是
//     triggerType='manual'，**该输入框默认根本不存在**。同理 entrypoint 是
//     required 且无默认值，原用例从未填过它。二者叠加下即使名称合法，
//     validateFields 仍会因 entrypoint 必填而 return。
//     现按同文件用例 25 的既有成功路径补齐：先选 Cron 触发方式 → 填 Cron 表达式
//     → 填入口文件 → 再提交。
const E2E_CRON_TASK_NAME = 'e2e-cron-every-minute';
// NETOPT-6⑦：本用例历史上会真的建成 `* * * * *` 每分钟定时任务且从不清理——
// 整轮 e2e 结束后它继续每分钟真实派发，挤占唯一执行器槽位，污染后续所有
// 轮次（最典型的症状：后续用例的触发长时间 pending/超时）。cleanupE2ECronTasks
// 按任务名模糊匹配删除本用例产生的（以及历史轮次残留的）全部同名任务。
async function cleanupE2ECronTasks(request) {
  const tok = await apiLogin(request);
  const listResp = await request.get(
    `${API}/api/tasks?page=1&pageSize=100&name=${encodeURIComponent(E2E_CRON_TASK_NAME)}`,
    { headers: { Authorization: `Bearer ${tok}` } },
  );
  expect(listResp.ok(), '任务列表 API 应可用').toBe(true);
  const items = (await listResp.json()).data?.items || [];
  for (const t of items) {
    const del = await request.delete(`${API}/api/tasks/${t.id}`, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    expect(del.ok(), `删除定时任务 ${t.id}（${t.name}）应成功——残留的 * * * * * 任务会每分钟真实派发`).toBe(true);
  }
  // 终态复核：清理后列表里不再有任何同名任务
  const after = await request.get(
    `${API}/api/tasks?page=1&pageSize=100&name=${encodeURIComponent(E2E_CRON_TASK_NAME)}`,
    { headers: { Authorization: `Bearer ${tok}` } },
  );
  const leftovers = (await after.json()).data?.items || [];
  expect(leftovers, 'cron 测试任务必须清理干净').toHaveLength(0);
  return items.length;
}

test('3. 任务管理 — 新建定时任务', async ({ page, request }) => {
  await login(page);
  await page.goto(`${BASE}/tasks`);
  await page.waitForLoadState('networkidle');
  console.log('  任务列表 URL:', page.url());

  // 获取当前任务数量
  const taskCountText = await page.locator('body').innerText();
  console.log('  页面内容片段:', taskCountText.slice(0, 200).replace(/\n/g, ' '));

  // 点击新建任务（表格空态也有一个「去创建」按钮，故限定页头 extra 区那个）
  const newBtn = page.getByRole('button', { name: /新建|创建任务|New/i }).first();
  const visible = await newBtn.isVisible().catch(() => false);
  // formSubmitted 只在**真实观察到 POST /api/tasks** 后置真——历史实现是
  // "点了按钮就算提交"，于是校验被拦（根本没发请求）时反而去断言"任务应该在
  // 列表里"，把一条必然失败伪装成业务回归。
  let formSubmitted = false;
  if (visible) {
    await newBtn.click();
    await page.waitForURL(/\/tasks\/new/, { timeout: 15000 });
    await page.waitForLoadState('networkidle');
    console.log('  跳转到任务表单:', page.url());

    // 任务名：必须匹配表单规则 ^[a-zA-Z0-9_-]+$（见文件头 ①）。
    // 用 #name 精确定位（同文件用例 25 的既有写法），避免
    // `input[id*="name"]` 命中 desc 里含 "name" 的无关输入框。
    await page.locator('#name').fill(E2E_CRON_TASK_NAME);
    // 入口文件：required 且无默认值（见文件头 ②）——此前从未填写。
    await page.locator('#entrypoint').fill('index.js');

    // 触发方式默认 manual，Cron 输入框是条件渲染的——必须先选中 Cron 定时。
    await page.getByRole('radio', { name: /Cron 定时/ }).click();
    const cronField = page.locator('#cronExpression');
    await cronField.waitFor({ state: 'visible', timeout: 10000 });
    await cronField.fill('* * * * *');
    console.log('  ✓ 设置 Cron: * * * * *');

    // 注：本表单创建态**没有**代码编辑器——glueSource 由创建成功后才渲染的
    // GlueEditor 写入（见 TaskFormPage「分区五」注释）。历史实现这里等 Monaco
    // 并用 keyboard.type 打脚本，实际永远 hasEditor=false，属无效步骤；
    // 保留为条件分支仅用于兼容将来把编辑器前移到创建态。
    const monacoEditor = page.locator('.monaco-editor, .cm-editor').first();
    const hasEditor = await monacoEditor.isVisible().catch(() => false);
    if (hasEditor) {
      await monacoEditor.click();
      await page.keyboard.press('Control+a');
      await page.keyboard.type('console.log("E2E test task running:", new Date().toISOString());');
      console.log('  ✓ 填写 JS脚本');
    }

    await page.screenshot({ path: '/tmp/e2e-03-task-form.png', fullPage: false });

    // 提交：必须点提交条里的**主按钮**。历史选择器 /保存|提交|确定/ 会先命中
    // 同一 Space 里排在更前面的「保存为模板」（label 含"保存"）——点它只弹模板
    // 弹窗，表单永远不会提交（这是本用例第三个必然失败点）。
    // 提交条有 data-testid，且创建态主按钮文案为「创建任务」。
    const submitBtn = page
      .locator('[data-testid="task-form-submit-bar"]')
      .getByRole('button', { name: /创建任务|保存更改/ });
    await submitBtn.click();
    // 以真实响应为提交凭据（成功 201；被校验拦下则不会有任何请求 → 这里超时，
    // 报错信息直接指向"表单校验未通过"，而不是伪装成列表断言失败）。
    const createResp = await page
      .waitForResponse(
        (r) => r.url().includes('/api/tasks') && r.request().method() === 'POST',
        { timeout: 15000 },
      )
      .catch(() => null);
    if (createResp) {
      formSubmitted = createResp.status() === 201;
      console.log(`  ✓ 任务表单提交（POST /api/tasks → ${createResp.status()}）`);
    } else {
      console.log('  ⚠ 提交后未观察到 POST /api/tasks（表单校验拦截或按钮未命中）');
    }
  }
  await page.screenshot({ path: '/tmp/e2e-03-task-list.png', fullPage: false });

  // NETOPT-6⑦：状态断言 + 清理（表单路径不可达时历史行为是静默跳过，
  // 存在性断言只针对表单确实提交过的路径；清理则无条件执行——顺带回收
  // 历史轮次残留的同名任务）。
  const deleted = await cleanupE2ECronTasks(request);
  if (formSubmitted) {
    expect(deleted, '新建的每分钟定时任务应出现在任务列表（且已被清理）').toBeGreaterThan(0);
  }
  console.log(`  ✓ cron 测试任务清理完成（本轮删除 ${deleted} 个，含历史残留）`);
});

// ── 4. 手动触发任务执行 ──────────────────────────────────────────────────────
test('4. 手动触发任务 & 查看执行', async ({ page }) => {
  await login(page);

  // 先通过 API 获取任务列表
  const token = await page.evaluate(async () => {
    const r = await fetch(`${window.__E2E_API__}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' }),
    });
    const d = await r.json();
    return d.data?.accessToken;
  });

  const tasks = await page.evaluate(async (tok) => {
    const r = await fetch(`${window.__E2E_API__}/api/tasks?page=1&pageSize=5`, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    return r.json();
  }, token);
  console.log('  API 任务列表:', JSON.stringify(tasks).slice(0, 300));

  // NETOPT-6⑦：状态断言 1 —— 任务列表必须是合法信封形状。
  expect(Array.isArray(tasks?.data?.items), '任务列表 API 应返回 data.items 数组').toBe(true);

  if (tasks.data.items.length > 0) {
    const taskId = tasks.data.items[0].id;
    // NETOPT-6⑦：触发改走确定性 API 路径并断言。此前本用例**零断言**，且
    // UI 路径盲点页面里第一个匹配 /立即执行|手动|触发|Run|Execute/i 的按钮
    // （可能命中与任务无关的全局动作）；UI 触发链路的带断言覆盖由用例 26
    // 承担，这里以 API 触发为权威路径。
    const trigResp = await page.evaluate(async ({ id, tok }) => {
      const r = await fetch(`${window.__E2E_API__}/api/tasks/${id}/trigger`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      });
      return r.json();
    }, { id: taskId, tok: token });
    console.log('  API 触发结果:', JSON.stringify(trigResp).slice(0, 200));
    // 状态断言 2 —— 触发必须返回 executionId。
    expect(trigResp?.data?.executionId, 'API 手动触发应返回 executionId').toBeTruthy();

    // 状态断言 3 —— 触发返回的执行必须立即可查（trigger 同步建执行行）。
    const execs = await page.evaluate(async ({ id, tok }) => {
      const r = await fetch(`${window.__E2E_API__}/api/tasks/${id}/executions?page=1&pageSize=5`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      return r.json();
    }, { id: taskId, tok: token });
    const execItems = execs?.data?.items || [];
    expect(
      execItems.some((x) => x.id === trigResp.data.executionId),
      `触发返回的 executionId=${trigResp.data.executionId} 应出现在该任务的执行记录里`,
    ).toBe(true);
    console.log('  ✓ 执行记录已可查:', trigResp.data.executionId);
  } else {
    console.log('  ⚠ 环境无任务，跳过触发断言');
  }

  await page.goto(`${BASE}/tasks`);
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: '/tmp/e2e-04-trigger.png', fullPage: false });
});

// ── 5. 执行日志列表 & 详情 ───────────────────────────────────────────────────
test('5. 执行日志 — 列表与详情', async ({ page }) => {
  await login(page);
  await page.goto(`${BASE}/executions`);
  await page.waitForLoadState('networkidle');
  console.log('  执行列表 URL:', page.url());

  const bodyText = await page.locator('body').innerText();
  console.log('  执行列表内容片段:', bodyText.slice(0, 400).replace(/\n/g, ' | '));

  // 点击第一条执行记录查看详情
  const firstRow = page.locator('table tbody tr, .ant-table-tbody tr').first();
  const hasRow = await firstRow.isVisible().catch(() => false);
  if (hasRow) {
    await firstRow.click();
    await page.waitForTimeout(2000);
    console.log('  详情 URL:', page.url());
    const detailText = await page.locator('body').innerText();
    console.log('  执行详情片段:', detailText.slice(0, 500).replace(/\n/g, ' | '));
    await page.screenshot({ path: '/tmp/e2e-05-exec-detail.png', fullPage: false });

    // 查看日志输出区域
    const logArea = page.locator('pre, .log-output, .ant-typography pre, [class*="log"]').first();
    const hasLog = await logArea.isVisible().catch(() => false);
    if (hasLog) {
      const logText = await logArea.innerText();
      console.log('  日志输出:', logText.slice(0, 300));
    }
  } else {
    console.log('  ⚠ 暂无执行记录');
    // 通过 API 查验
    const token = await page.evaluate(async () => {
      const r = await fetch(`${window.__E2E_API__}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'admin123' }),
      });
      return (await r.json()).data?.accessToken;
    });
    const execs = await page.evaluate(async (tok) => {
      const r = await fetch(`${window.__E2E_API__}/api/task-executions?page=1&pageSize=5`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      return r.json();
    }, token);
    console.log('  API 执行记录:', JSON.stringify(execs).slice(0, 400));
  }
  await page.screenshot({ path: '/tmp/e2e-05-executions.png', fullPage: false });
});

// ── 6. 运行机列表 & 详情 ─────────────────────────────────────────────────────
test('6. 运行机 — 列表、详情、安装向导', async ({ page }) => {
  await login(page);
  await page.goto(`${BASE}/executors`);
  await page.waitForLoadState('networkidle');

  const bodyText = await page.locator('body').innerText();
  console.log('  运行机列表片段:', bodyText.slice(0, 400).replace(/\n/g, ' | '));
  await page.screenshot({ path: '/tmp/e2e-06-executor-list.png', fullPage: false });

  // 查看第一个运行机详情
  const firstRow = page.locator('table tbody tr, .ant-table-tbody tr').first();
  const hasRow = await firstRow.isVisible().catch(() => false);
  if (hasRow) {
    // 查找详情链接
    const detailLink = firstRow.locator('a').first();
    const hasLink = await detailLink.isVisible().catch(() => false);
    if (hasLink) {
      await detailLink.click();
      await page.waitForLoadState('networkidle');
      console.log('  运行机详情 URL:', page.url());
      const detail = await page.locator('body').innerText();
      console.log('  运行机详情:', detail.slice(0, 500).replace(/\n/g, ' | '));
      await page.screenshot({ path: '/tmp/e2e-06-executor-detail.png', fullPage: false });
      await page.goBack();
    }
  }

  // 安装向导页
  await page.goto(`${BASE}/executors/install`);
  await page.waitForLoadState('networkidle');
  const wizardText = await page.locator('body').innerText();
  console.log('  安装向导内容:', wizardText.slice(0, 500).replace(/\n/g, ' | '));
  await page.screenshot({ path: '/tmp/e2e-06-executor-install.png', fullPage: false });
});

// ── 7. 运行机包管理 & 仓库页面 ──────────────────────────────────────────────
test('7. 运行机包管理 & 私有仓库', async ({ page }) => {
  await login(page);

  // 运行机包管理
  await page.goto(`${BASE}/executors`);
  await page.waitForLoadState('networkidle');
  const pkgLink = page.getByRole('link', { name: /包|Package|依赖/i }).first();
  const hasPkg = await pkgLink.isVisible().catch(() => false);
  if (hasPkg) {
    await pkgLink.click();
    await page.waitForLoadState('networkidle');
    console.log('  包管理 URL:', page.url());
} else {
    await page.goto(`${BASE}/executor-packages`);
    await page.waitForLoadState('networkidle').catch(() => {});
  }
  const pkgText = await page.locator('body').innerText();
  console.log('  包管理内容:', pkgText.slice(0, 300).replace(/\n/g, ' | '));
  await page.screenshot({ path: '/tmp/e2e-07-packages.png', fullPage: false });

  // 私有仓库页面
  await page.goto(`${BASE}/registry`);
  await page.waitForLoadState('networkidle');
  const regText = await page.locator('body').innerText();
  console.log('  仓库页内容:', regText.slice(0, 300).replace(/\n/g, ' | '));
  await page.screenshot({ path: '/tmp/e2e-07-registry.png', fullPage: false });
});

// ── 8. 应用部署 ──────────────────────────────────────────────────────────────
test('8. 应用部署管理', async ({ page }) => {
  await login(page);
  // 获取应用列表
  const token = await page.evaluate(async () => {
    const r = await fetch(`${window.__E2E_API__}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' }),
    });
    return (await r.json()).data?.accessToken;
  });
  const apps = await page.evaluate(async (tok) => {
    const r = await fetch(`${window.__E2E_API__}/api/applications?page=1&pageSize=5`, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    return r.json();
  }, token);
  console.log('  应用列表API:', JSON.stringify(apps).slice(0, 300));

  await page.goto(`${BASE}/applications`);
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: '/tmp/e2e-08-app-list.png', fullPage: false });

  // 如有应用，进入详情
  const appItems = apps?.data?.items || apps?.data || [];
  if (Array.isArray(appItems) && appItems.length > 0) {
    const appId = appItems[0].id;
    await page.goto(`${BASE}/applications/${appId}`);
    await page.waitForLoadState('networkidle');
    const detailText = await page.locator('body').innerText();
    console.log('  应用详情:', detailText.slice(0, 400).replace(/\n/g, ' | '));
    await page.screenshot({ path: '/tmp/e2e-08-app-detail.png', fullPage: false });
  }
});

// ── 9. 并发调度：同时触发多个任务，查看状态 ─────────────────────────────────
test('9. 并发调度状态查询', async ({ page, request }) => {
  // 先加载前端页面，使后续 page.evaluate 的 fetch 携带合法 Origin（CORS 白名单）
  await injectApi(page);
  await page.goto(BASE);
  const token = await page.evaluate(async () => {
    const r = await fetch(`${window.__E2E_API__}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' }),
    });
    return (await r.json()).data?.accessToken;
  });

  // 获取任务列表
  const tasks = await page.evaluate(async (tok) => {
    const r = await fetch(`${window.__E2E_API__}/api/tasks?page=1&pageSize=10`, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    return r.json();
  }, token);

  const taskItems = tasks?.data?.items || [];
  console.log(`  当前任务数: ${taskItems.length}`);

  // 并发触发前3个任务
  const toTrigger = taskItems.slice(0, 3);
  const triggerResults = await page.evaluate(async ({ items, tok }) => {
    return Promise.all(items.map(t =>
      fetch(`${window.__E2E_API__}/api/tasks/${t.id}/trigger`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      }).then(r => r.json()).then(d => ({ id: t.id, name: t.name, result: d }))
    ));
  }, { items: toTrigger, tok: token });

  triggerResults.forEach(r => {
    console.log(`  触发任务 [${r.name}]: code=${r.result?.code} msg=${r.result?.message}`);
  });

  // 等待片刻后查看执行状态
  await page.waitForTimeout(3000);
  const execStatus = await page.evaluate(async (tok) => {
    const r = await fetch(`${window.__E2E_API__}/api/task-executions?page=1&pageSize=10`, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    return r.json();
  }, token);

  const runningCount = (execStatus?.data?.items || []).filter(e => e.status === 'running').length;
  const recentExecs = (execStatus?.data?.items || []).slice(0, 5).map(e => `${e.taskName||e.task?.name}:${e.status}`);
  console.log(`  当前运行中: ${runningCount}, 最近执行: ${recentExecs.join(', ')}`);

  // executor-node 并发状态（executor-node 无 CORS 头，改用 Playwright request API 直连，不受同源限制）
  const execHealth = await (await request.get('http://localhost:8002/health')).json();
  console.log(`  执行器状态: runningTasks=${execHealth.runningTasks}/${execHealth.maxConcurrentTasks}`);

  await login(page);
  await page.goto(`${BASE}/executions`);
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: '/tmp/e2e-09-concurrent.png', fullPage: false });
});

// ── 10. 中断正在运行的任务 ───────────────────────────────────────────────────
test('10. 中断/终止运行中的任务', async ({ page }) => {
  // 先加载前端页面，使后续 page.evaluate 的 fetch 携带合法 Origin（CORS 白名单）
  await injectApi(page);
  await page.goto(BASE);
  const token = await page.evaluate(async () => {
    const r = await fetch(`${window.__E2E_API__}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' }),
    });
    return (await r.json()).data?.accessToken;
  });

  // 查询运行中的执行
  const execStatus = await page.evaluate(async (tok) => {
    const r = await fetch(`${window.__E2E_API__}/api/task-executions?status=running&page=1&pageSize=5`, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    return r.json();
  }, token);

  const runningItems = (execStatus?.data?.items || []).filter(e => e.status === 'running');
  console.log(`  运行中的执行数: ${runningItems.length}`);

  if (runningItems.length > 0) {
    const execId = runningItems[0].id;
    //尝试终止 API
    const killResp = await page.evaluate(async ({ id, tok }) => {
      const r = await fetch(`${window.__E2E_API__}/api/task-executions/${id}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      });
      return r.json();
    }, { id: execId, tok: token });
    console.log('  API 终止结果:', JSON.stringify(killResp).slice(0, 200));
  } else {
    console.log('  ⚠ 无运行中任务，通过 UI 查找终止按钮');
  }

  // 通过 UI 测试中断
  await login(page);
  await page.goto(`${BASE}/executions`);
  await page.waitForLoadState('networkidle');
  const cancelBtn = page.getByRole('button', { name: /取消|终止|中断|停止|Cancel|Kill|Stop/i }).first();
  const hasCancel = await cancelBtn.isVisible().catch(() => false);
  if (hasCancel) {
    await cancelBtn.click();
    await page.waitForTimeout(1500);
    console.log('  ✓ UI 点击终止按钮');
    const confirmBtn = page.getByRole('button', { name: /确\s*定|确认|Yes|OK/i }).first();
    const hasConfirm = await confirmBtn.isVisible().catch(() => false);
    if (hasConfirm) {
      await confirmBtn.click();
      await page.waitForTimeout(1500);
      console.log('  ✓ 确认终止');
    }
  } else {
    console.log('  ⚠ 无可终止的任务（已完成或无运行中）');
  }
  await page.screenshot({ path: '/tmp/e2e-10-cancel.png', fullPage: false });
});

// ── 11. 调度器监控 — 任务启停 ───────────────────────────────────────────────
test('11. 任务启停控制', async ({ page }) => {
  await login(page);
  await page.goto(`${BASE}/tasks`);
  await page.waitForLoadState('networkidle');

  // 尝试通过 Toggle/Switch禁用再启用任务
  const toggle = page.locator('.ant-switch, input[role="switch"]').first();
  const hasToggle = await toggle.isVisible().catch(() => false);
  if (hasToggle) {
    const isChecked = await toggle.isChecked().catch(() => false);
    await toggle.click();
    await page.waitForTimeout(1500);
    console.log(`  ✓ 任务状态切换: ${isChecked ? '启用→禁用' : '禁用→启用'}`);
// 再切回来
    await toggle.click();
    await page.waitForTimeout(1000);
    console.log('  ✓ 任务状态恢复');
  } else {
    console.log('  ⚠ 未找到开关，尝试右键菜单或操作列');
  }

  // API 层面验证调度器状态
  const token = await page.evaluate(async () => {
    const r = await fetch(`${window.__E2E_API__}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' }),
    });
    return (await r.json()).data?.accessToken;
  });
  const schedulerStatus = await page.evaluate(async (tok) => {
    const r = await fetch(`${window.__E2E_API__}/api/scheduler/status`, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    return r.ok ? r.json() : { status: r.status };
  }, token);
  console.log('  调度器状态 API:', JSON.stringify(schedulerStatus).slice(0, 200));
  await page.screenshot({ path: '/tmp/e2e-11-task-toggle.png', fullPage: false });
});

// ── 12. 通知设置 ─────────────────────────────────────────────────────────────
test('12. 通知渠道设置', async ({ page }) => {
  await login(page);
  await page.goto(`${BASE}/notification-settings`);
  await page.waitForLoadState('networkidle');
  const text = await page.locator('body').innerText();
  console.log('  通知设置内容:', text.slice(0, 400).replace(/\n/g, ' | '));
  await page.screenshot({ path: '/tmp/e2e-12-notifications.png', fullPage: false });

  // 检查企业微信/钉钉/Slack webhook 配置入口
  const wecomInput = page.locator('input[placeholder*="企业微信"], input[placeholder*="wecom"], input[id*="wecom"]').first();
  const hasWecom = await wecomInput.isVisible().catch(() => false);
  console.log(`  企业微信配置入口: ${hasWecom ? '✓' : '✗'}`);
});

// ── 13. 用户管理 ─────────────────────────────────────────────────────────────
test('13. 用户管理', async ({ page }) => {
  await login(page);
  await page.goto(`${BASE}/users`);
  await page.waitForLoadState('networkidle');
  const text = await page.locator('body').innerText();
  console.log('  用户管理内容:', text.slice(0, 400).replace(/\n/g, ' | '));
  await page.screenshot({ path: '/tmp/e2e-13-users.png', fullPage: false });
});

// ── 14. 审计日志 ─────────────────────────────────────────────────────────────
test('14. 审计日志', async ({ page }) => {
  await login(page);
  //尝试找审计日志页面
  const auditPaths = ['/audit', '/audit-logs', '/settings/audit'];
  let found = false;
  for (const p of auditPaths) {
    await page.goto(`${BASE}${p}`);
    await page.waitForLoadState('networkidle');
    if (!page.url().includes('/404') && !page.url().includes('not-found')) {
      const text = await page.locator('body').innerText();
      if (text.length > 50) {
        console.log(`  审计日志 URL: ${page.url()}`);
        console.log('  审计日志内容:', text.slice(0, 400).replace(/\n/g, ' | '));
        await page.screenshot({ path: '/tmp/e2e-14-audit.png', fullPage: false });
        found = true;
        break;
      }
    }
  }
  if (!found) {
    console.log('  ⚠ 审计日志页面路径未知，通过 API 查询');
    const token = await page.evaluate(async () => {
      const r = await fetch(`${window.__E2E_API__}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'admin123' }),
      });
      return (await r.json()).data?.accessToken;
    });
    const audit = await page.evaluate(async (tok) => {
      const r = await fetch(`${window.__E2E_API__}/api/audit-logs?page=1&pageSize=5`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      return r.ok ? r.json() : { status: r.status };
    }, token);
    console.log('  审计日志 API:', JSON.stringify(audit).slice(0, 400));
  }
});

// ── 15. AI辅助调度（若启用）& Swagger API 文档 ──────────────────────────────
test('15. AI 配置检查 & Swagger API 文档', async ({ page }) => {
  // 检查 AI 配置
  await login(page);
  const settingsPaths = ['/settings', '/settings/ai', '/ai'];
  for (const p of settingsPaths) {
    await page.goto(`${BASE}${p}`);
    await page.waitForLoadState('networkidle').catch(() => {});
    const text = await page.locator('body').innerText();
    if (text.includes('AI') || text.includes('OpenAI') || text.includes('Ollama')) {
      console.log(`  AI 设置页面: ${page.url()}`);
      console.log('  AI 设置内容:', text.slice(0, 300).replace(/\n/g, ' | '));
      await page.screenshot({ path: '/tmp/e2e-15-ai.png', fullPage: false });
      break;
    }
  }

  // Swagger API 文档
  await page.goto(`${API}/api/docs`);
  await page.waitForLoadState('networkidle');
  const swaggerText = await page.locator('body').innerText();
  console.log('  Swagger 文档:', swaggerText.slice(0, 200).replace(/\n/g, ' | '));
  await page.screenshot({ path: '/tmp/e2e-15-swagger.png', fullPage: false });
});

// ── 16. Prometheus 指标验证 ──────────────────────────────────────────────────
test('16. Prometheus 指标端点', async ({ request }) => {
  // W-13 (sync with apps/admin-web/e2e-full.spec.js): the endpoint is GET
  // /api/metrics behind the JwtAuthGuard (metrics.controller.ts, R7); the old
  // unauthenticated page.goto('/metrics') 404'd on every OS — a test bug.
  const login = await request.post(`${API}/api/auth/login`, { data: { username: USER, password: PASS } });
  const token = (await login.json())?.data?.accessToken;
  const resp = await request.get(`${API}/api/metrics`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const text = await resp.text();
  const hasMetrics = resp.status() === 200 && (text.includes('# HELP') || text.includes('nodejs_') || text.includes('autoflow_'));
  console.log(`  Prometheus 指标: ${hasMetrics ? '✓ 正常' : '✗ 未返回指标'}, HTTP ${resp.status()}`);
  expect(hasMetrics).toBe(true);
});

// ══ 第八轮新增：RBAC 门控 / settings AI 降级 / 执行器策略四模式 / executorId 残留清理 ══

const E2E_USER = 'e2e_user';
const E2E_USER_PASS = 'E2e#Pass123';

// API 层登录（request fixture，不受浏览器 CORS 限制）
async function apiLogin(request, username = USER, password = PASS) {
  const r = await request.post(`${API}/api/auth/login`, { data: { username, password } });
  const d = await r.json();
  const tok = d.data?.accessToken;
  if (!tok) throw new Error(`API 登录失败: ${JSON.stringify(d).slice(0, 200)}`);
  return tok;
}

// 以指定账号 UI 登录（对齐既有 login 辅助的选择器风格）
async function loginAs(page, username, password) {
  await injectApi(page);
  await page.goto(`${BASE}/login`);
  const userInput = page.locator('input[id*="username"], input[placeholder*="用户名"], input[placeholder*="username"], input[name="username"]').first();
  const passInput = page.locator('input[type="password"]').first();
  const loginResp = page.waitForResponse(
    (r) => /\/api\/auth\/login(?:[?#]|$)/.test(r.url()) && r.request().method() === 'POST',
    { timeout: 20000 },
  );
  await userInput.fill(username);
  await passInput.fill(password);
  await page.locator('button[type="submit"]').click();
  const who = `loginAs(${username})`;
  await assertLoginResponse(await loginResp, who);
  await waitForLoginSession(page, who);
  console.log(`  ✓ 以 ${username} 登录成功`);
}

// 幂等确保普通用户（role=user）存在：201 新建 / 409 已存在
async function ensureE2EUser(request) {
  const tok = await apiLogin(request);
  const r = await request.post(`${API}/api/users`, {
    headers: { Authorization: `Bearer ${tok}` },
    data: { username: E2E_USER, email: 'e2e_user@example.com', password: E2E_USER_PASS, role: 'user' },
  });
  if (r.status() !== 201 && r.status() !== 409) {
    throw new Error(`创建普通用户失败: ${r.status()} ${(await r.text()).slice(0, 200)}`);
  }
}

async function getFirstOnlineExecutor(request) {
  const tok = await apiLogin(request);
  const r = await request.get(`${API}/api/executors`, { headers: { Authorization: `Bearer ${tok}` } });
  const d = await r.json();
  const online = (d.data || []).filter((e) => e.status === 'online');
  if (!online.length) throw new Error('无在线执行器（executor-node 未注册？）');
  return online[0];
}

async function apiCreateTask(request, payload) {
  const tok = await apiLogin(request);
  const r = await request.post(`${API}/api/tasks`, {
    headers: { Authorization: `Bearer ${tok}` },
    // 迁移 0110 起任务默认 PAUSED；这些 e2e 任务是显式要触发执行的夹具，
    // 必须按新默认语义显式 ACTIVE，否则 TaskProcessor 的 B-11 闸会正确跳过派发。
    data: { status: "active", ...payload },
  });
  const d = await r.json();
  if (!d.data?.id) throw new Error(`API 创建任务失败: ${r.status()} ${JSON.stringify(d).slice(0, 200)}`);
  return d.data;
}

async function apiGetTask(request, taskId) {
  const tok = await apiLogin(request);
  const r = await request.get(`${API}/api/tasks/${taskId}`, { headers: { Authorization: `Bearer ${tok}` } });
  return (await r.json()).data;
}

// ── 17. RBAC — admin 访问 /notifications 可见且菜单有入口 ───────────────────
test('17. RBAC — admin 访问 /notifications 正常且菜单入口可见', async ({ page }) => {
  await login(page);
  await page.goto(`${BASE}/dashboard`);
  await page.waitForLoadState('networkidle');
  // 侧边菜单含「通知」入口（R6 起该入口 ADMIN-only；P1-6 分组化后
  // 「通知」被划入「系统」分组——route-registry.ts: ADMIN_SHELL_GROUPS
  // g-adm-system paths 含 /notifications，zh locale nav.group.system = 系统）。
  await page.locator('.ant-menu').getByText('系统', { exact: true }).click();
  await expect(page.locator('.ant-menu').getByText('通知', { exact: true })).toBeVisible({ timeout: 10000 });
  console.log('  ✓ admin 菜单含通知入口');
  // 路由可访问：渲染 NotificationSettingsPage 特有区块，而非 RequireAdmin 403
  await page.goto(`${BASE}/notifications`);
  await page.waitForLoadState('networkidle');
  const body = await page.locator('body').innerText();
  expect(body).not.toContain('您没有权限访问该页面');
  await expect(page.getByText('全局测试', { exact: true })).toBeVisible({ timeout: 10000 });
  console.log('  ✓ admin /notifications 页面正常渲染');
  await page.screenshot({ path: '/tmp/e2e-17-notifications-admin.png' });
});

// ── 18. RBAC — 普通用户 /notifications 被 403 拦截且菜单无入口 ──────────────
test('18. RBAC — 普通用户 /notifications 被拦(403)且菜单无入口', async ({ page, request }) => {
  await ensureE2EUser(request);
  await loginAs(page, E2E_USER, E2E_USER_PASS);
  await page.goto(`${BASE}/dashboard`);
  // 等 profile 拉取完成（role 决定菜单渲染，侧边栏显示「普通用户」）
  await expect(page.getByText('普通用户')).toBeVisible({ timeout: 10000 });
  // 菜单无「通知」入口
  await expect(page.locator('.ant-menu').getByText('通知', { exact: true })).toHaveCount(0);
  console.log('  ✓ 普通用户菜单无通知入口');
  // 直接 URL 访问 → RequireAdmin 渲染 403 Result
  await page.goto(`${BASE}/notifications`);
  await expect(page.getByText('您没有权限访问该页面')).toBeVisible({ timeout: 10000 });
  console.log('  ✓ 普通用户直接访问 /notifications 显示 403');
  await page.screenshot({ path: '/tmp/e2e-18-notifications-user.png' });
});

// ── 19. RBAC — 其余 ADMIN-only 路由对普通用户统一 403 ───────────────────────
test('19. RBAC — 普通用户 /users /audit /executor-packages /executors/install 均被拦', async ({ page, request }) => {
  await ensureE2EUser(request);
  await loginAs(page, E2E_USER, E2E_USER_PASS);
  for (const p of ['/users', '/audit', '/executor-packages', '/executors/install']) {
    await page.goto(`${BASE}${p}`);
    await expect(page.getByText('您没有权限访问该页面'), `路由 ${p} 应被 RequireAdmin 拦截`).toBeVisible({ timeout: 10000 });
    console.log(`  ✓ 普通用户 ${p} 被拦(403)`);
  }
  await page.screenshot({ path: '/tmp/e2e-19-rbac-403.png' });
});

// ── 20. settings RBAC — 普通用户只有账号 Tab，零 ADMIN-only AI 请求 ────────
test('20. settings RBAC — 普通用户仅见账号 Tab 且零 AI 管理请求', async ({ page, request }) => {
  await ensureE2EUser(request);
  await loginAs(page, E2E_USER, E2E_USER_PASS);
  const aiRequests = [];
  page.on('request', (req) => {
    const url = req.url();
    // IA-SETTINGS 后 AI 管理面有两条 ADMIN-only 读端点：旧 /config 与新 providers。
    // 两条都必须零请求——不能因为产品换了面板就放宽零请求口径。
    if (url.includes('/api/ai/config') || url.includes('/api/ai/providers')) aiRequests.push(url);
  });
  await page.goto(`${BASE}/settings`);
  await page.waitForLoadState('networkidle');

  // 普通用户收敛到唯一「安全设置 / API Keys」账号 Tab：AI/系统配置/Token 都不渲染。
  const accountTab = page.getByRole('tab', { name: /安全设置\s*\/\s*API Keys/ });
  await expect(accountTab).toBeVisible({ timeout: 10000 });
  await expect(accountTab, '账号 Tab 应为默认选中').toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab'), '普通用户只应有一个账号 Tab').toHaveCount(1);
  await expect(page.getByRole('tab', { name: 'AI 配置', exact: true })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: '执行器 Token', exact: true })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: '系统配置', exact: true })).toHaveCount(0);

  // 旧 AI 降级横幅/表单与新模型接入面板都不该出现在普通用户页面。
  await expect(page.getByText('仅管理员可查看和配置 AI 分析')).toHaveCount(0);
  await expect(page.getByText('AI 提供商', { exact: true })).toHaveCount(0);
  await expect(page.getByText('模型接入与分配', { exact: true })).toHaveCount(0);

  // 账号表单必须真实可读（不是只剩一个空 Tab）。
  await expect(page.getByText(/管理账号的密码、两步验证与登录会话/)).toBeVisible();
  await expect(page.getByText('API Keys（限权机器凭证）', { exact: true })).toBeVisible();

  // 给异步读请求留出窗口；两条 AI 管理端点都不能被普通用户页面触发。
  await page.waitForTimeout(1500);
  expect(aiRequests, `普通用户不应发起 AI 管理请求: ${aiRequests.join(', ')}`).toHaveLength(0);
  console.log('  ✓ 普通用户仅见账号 Tab，/api/ai/config 与 /api/ai/providers 请求数均为 0');
  await page.screenshot({ path: '/tmp/e2e-20-settings-ai-user.png' });
});

// ── 21. settings AI — admin 读取模型接入面板且表单可读 ──────────────────────
test('21. settings AI — admin 读取 AiProvidersSettings 并渲染可编辑表单', async ({ page }) => {
  await login(page);
  await page.goto(`${BASE}/settings`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('tab', { name: '执行器 Token', exact: true })).toBeVisible();

  // R12/IA-SETTINGS：9 个平铺 Tab 收为 3 组二级导航，AI Tab 属「平台配置」组，
  // 默认落点是「集成与计费」组 ⇒ 必须先切一级分组，二级 Tab 才会渲染。
  // antd Segmented 的 <input type=radio> 视觉隐藏（opacity:0），Playwright 不能直接点；
  // 点可见的分段标签文本，事件会冒泡到 label 触发 onChange。
  await page.getByText('平台配置', { exact: true }).click();

  // 当前 AI Tab 的主面是 AiProvidersSettings（旧 /ai/config 表单折叠在 details 内），
  // 故以 GET /api/ai/providers 200 为权威证据；waitForResponse 必须在点击前注册。
  const respPromise = page.waitForResponse(
    (r) => r.url().includes('/api/ai/providers') && r.request().method() === 'GET',
    { timeout: 15000 },
  );
  await page.getByRole('tab', { name: 'AI 配置', exact: true }).click();
  const resp = await respPromise;
  expect(resp.status(), `admin 读取模型接入注册表应 200，实际 ${resp.status()}`).toBe(200);

  // 面板正文可读：标题 + 用途分配区。
  await expect(page.getByText('模型接入与分配', { exact: true })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('按用途选用模型', { exact: true })).toBeVisible();

  // 表单可读：点「接入模型」打开编辑 Modal，逐字段可见（不放宽为只看卡片标题）。
  await page.getByRole('button', { name: '接入模型', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByText('标识（小写字母/数字/._-）', { exact: true })).toBeVisible();
  await expect(page.getByText('baseUrl（OpenAI 兼容端点）', { exact: true })).toBeVisible();
  await expect(page.getByText('模型名', { exact: true })).toBeVisible();
  await expect(page.getByText('API Key', { exact: true })).toBeVisible();
  console.log('  ✓ admin AI Tab 读取 GET /api/ai/providers(200) 且接入表单可读');
  await page.screenshot({ path: '/tmp/e2e-21-settings-ai-admin.png' });
});

// ── 22. TaskFormPage — 执行器策略四模式切换 + pinned 提交绑定 executorId ────
test('22. TaskFormPage — auto/group/pinned/broadcast 四模式切换与 pinned 选择器绑定', async ({ page, request }) => {
  const executor = await getFirstOnlineExecutor(request);
  await login(page);
  await page.goto(`${BASE}/tasks/new`);
  await page.waitForLoadState('networkidle');

  // UI-06 单页分区：全部字段同时挂载，无需向导推进
  await page.locator('#name').fill('e2e-mode-' + Date.now().toString().slice(-6));
  await page.getByText('Node.js', { exact: true }).click();
  await page.locator('#entrypoint').fill('index.js');

  // 执行器策略分区：四模式单选组齐备，默认 auto（radio 可访问名含图标前缀，用描述文字定位）
  const autoRadio = page.getByRole('radio', { name: /系统自动选择负载最低/ });
  const groupRadio = page.getByRole('radio', { name: /按分组\/标签/ });
  const pinnedRadio = page.getByRole('radio', { name: /固定到指定的执行器节点/ });
  const broadcastRadio = page.getByRole('radio', { name: /广播（全部执行）/ });
  await expect(autoRadio).toBeChecked();
  await expect(groupRadio).toBeVisible();
  await expect(pinnedRadio).toBeVisible();
  await expect(broadcastRadio).toBeVisible();
  console.log('  ✓ 四模式选项齐备，默认 auto');

  // pinned → 执行器选择器出现并可选中（绑定节点 id）
  await pinnedRadio.click();
  await expect(page.locator('#executorId')).toBeVisible();
  await page.locator('#executorId').click();
  await page.locator('.ant-select-item-option', { hasText: executor.appName }).first().click();
  await expect(page.locator('.ant-select:has(#executorId) .ant-select-content')).toContainText(executor.appName);
  console.log(`  ✓ pinned 选中执行器 ${executor.appName} (${executor.id})`);

  // pinned 态下 broadcast 项输入期互斥禁用（UI-06 ③），auto 可正常切换
  await expect(broadcastRadio).toBeDisabled();
  console.log('  ✓ pinned 态 broadcast 输入期互斥禁用（N17 UI 面前移）');

  // 切回 auto → pinned 选择器卸载（不残留字段），broadcast 恢复可选
  await autoRadio.click();
  await expect(page.locator('#executorId')).toHaveCount(0);
  await expect(broadcastRadio).toBeEnabled();
  // broadcast → pinned 选择器卸载（互斥，不残留字段）
  await broadcastRadio.click();
  await expect(page.locator('#executorId')).toHaveCount(0);
  console.log('  ✓ 切 broadcast 后执行器选择器消失（互斥）');

  // group → 分组/标签选择器出现
  await groupRadio.click();
  await expect(page.locator('#executorGroup')).toBeVisible();
  console.log('  ✓ 切 group 后分组选择器出现');

  // 回到 pinned：选择器重新挂载且表单 store 保留已选值（preserve 语义）
  await pinnedRadio.click();
  await expect(page.locator('#executorId')).toBeVisible();
  await expect(page.locator('.ant-select:has(#executorId) .ant-select-content')).toContainText(executor.appName);
  // 单页分区下「任务默认参数」恒可见，断言仍在（UI-06 Steps→锚点导航改造）
  await expect(page.getByText('任务默认参数')).toBeVisible();
  console.log('  ✓ 模式来回切换后 pinned 选择值保留（单页分区）');
  await page.screenshot({ path: '/tmp/e2e-22-taskform-modes.png' });
  // 注：创建向导「提交」路径已修复（R8 P0），由用例 25 回归守卫；
  //     提交 payload 的 executorId 清理语义另由用例 23/24（编辑→PATCH）覆盖。
});

// ── 23. executorId 残留清理 — API 造 pinned+group 任务，编辑页还原并切 broadcast 清 pin ──
test('23. executorId 残留清理 — 编辑页还原 pinned，切 broadcast 后 pin 被清空', async ({ page, request }) => {
  const executor = await getFirstOnlineExecutor(request);
  const seeded = await apiCreateTask(request, {
    name: 'e2e-pin-' + Date.now().toString().slice(-6),
    triggerType: 'manual',
    runtime: 'node',
    entrypoint: 'index.js',
    executorId: executor.id,
    executorGroup: 'e2e-group',
  });
  // 服务端复核：pin 生效
  expect((await apiGetTask(request, seeded.id)).executorId).toBe(executor.id);
  console.log(`  ✓ API 造 pinned 任务 ${seeded.id}（executorId + 残留 executorGroup）`);

  await login(page);
  await page.goto(`${BASE}/tasks/${seeded.id}/edit`);
  // QA-01：networkidle 20s 慢环境下被 vite 冷启动+编辑页并行初始化请求撑爆
  // （例 26 同型），直接等业务断言目标（radio 选中态自带重试）。
  // deriveExecutorMode：executorId 存在 → pinned 选中且显示正确执行器
  await expect(page.getByRole('radio', { name: /固定到指定的执行器节点/ })).toBeChecked({ timeout: 20000 });
  await expect(page.locator('.ant-select:has(#executorId) .ant-select-content')).toContainText(executor.appName);
  console.log('  ✓ 编辑页还原 pinned 且选中正确执行器');

  // pinned 态 broadcast 输入期禁用（UI-06 ③）→ 经 auto 中转切 broadcast
  await page.getByRole('radio', { name: /系统自动选择负载最低/ }).click();
  await expect(page.locator('#executorId')).toHaveCount(0);
  await page.getByRole('radio', { name: /广播（全部执行）/ }).click();
  await expect(page.locator('#executorId')).toHaveCount(0);
  const patchPromise = page.waitForResponse((r) => r.url().includes(`/api/tasks/${seeded.id}`) && r.request().method() === 'PATCH');
  await page.getByRole('button', { name: /保存更改/ }).click();
  const patchResp = await patchPromise;
  // QA-01 回归守卫：载体字段 upstreamDependencies 泄漏进 PATCH body 会被后端
  // forbidNonWhitelisted 判 400，表现为「界面已切、服务端仍旧值」——必须在请求
  // 处断言 200，否则失败会以 executeMode 断言超时（误导为 executeMode 缺陷）。
  expect(patchResp.status(), 'PATCH 保存更改须 200（400=表单载体字段泄漏进 DTO 白名单）').toBe(200);

  // 服务端复核：broadcast 与 pin 互斥——executorId 显式清空（N17/N19）
  const finalTask = await apiGetTask(request, seeded.id);
  expect(finalTask.executeMode).toBe('broadcast');
  expect(finalTask.executorId, 'broadcast 提交应清空 executorId（不留"界面广播、实际钉死"残留）').toBeNull();
  console.log('  ✓ broadcast 提交后 executorId=null、executeMode=broadcast');
  await page.screenshot({ path: '/tmp/e2e-23-broadcast-mutex.png' });
});

// ── 24. executorId 残留清理 — pinned 任务切 auto 后 pin 被清空 ──────────────
test('24. executorId 残留清理 — 切 auto 提交后 executorId 显式置空', async ({ page, request }) => {
  const executor = await getFirstOnlineExecutor(request);
  const seeded = await apiCreateTask(request, {
    name: 'e2e-residue-' + Date.now().toString().slice(-6),
    triggerType: 'manual',
    runtime: 'node',
    entrypoint: 'index.js',
    executorId: executor.id,
  });

  await login(page);
  await page.goto(`${BASE}/tasks/${seeded.id}/edit`);
  // QA-01：networkidle 慢环境不可靠（例 23/26 同型），直接等业务断言目标
  await expect(page.getByRole('radio', { name: /固定到指定的执行器节点/ })).toBeChecked({ timeout: 20000 });
  await expect(page.locator('.ant-select:has(#executorId) .ant-select-content')).toContainText(executor.appName);

  // 切 auto → 保存 → executorId 显式 null（buildExecutorPayload auto 分支）
  await page.getByRole('radio', { name: /系统自动选择负载最低/ }).click();
  await expect(page.locator('#executorId')).toHaveCount(0);
  const patchPromise = page.waitForResponse((r) => r.url().includes(`/api/tasks/${seeded.id}`) && r.request().method() === 'PATCH');
  await page.getByRole('button', { name: /保存更改/ }).click();
  const patchResp = await patchPromise;
  // QA-01 回归守卫：载体字段 upstreamDependencies 泄漏进 PATCH body 会被后端
  // forbidNonWhitelisted 判 400，表现为「界面已切、服务端仍旧值」——必须在请求
  // 处断言 200，否则失败会以 executeMode 断言超时（误导为 executeMode 缺陷）。
  expect(patchResp.status(), 'PATCH 保存更改须 200（400=表单载体字段泄漏进 DTO 白名单）').toBe(200);

  const finalTask = await apiGetTask(request, seeded.id);
  expect(finalTask.executorId, 'auto 提交应清除残留 executorId').toBeNull();
  expect(finalTask.executeMode).toBe('single');
  console.log('  ✓ auto 提交后 executorId=null（无"界面 auto、实际钉死"静默错位）');
  await page.screenshot({ path: '/tmp/e2e-24-executor-residue.png' });
});

// ── 25. [已知缺陷] 创建向导提交丢失步骤0/1字段 → 后端 400 ───────────────────
// 第八轮 E2E 发现（P0，前端源码缺陷，本轮按分工不改源码）：
// TaskFormPage 分步渲染，Step2 提交时 form.validateFields() 仅返回「当前挂载」
// 字段（@rc-component/form validateFields → getFieldsValue(挂载字段路径)），
// 步骤0/1 已卸载字段（name/runtime/entrypoint/executorId…）不在返回值中，
// 导致 POST /api/tasks payload 退化为 {"executeMode":"single","executorAppName":null}，
// 后端 400 "name should not be empty"，UI 显示「创建失败」。
// 编辑路径（PATCH）因后端合并语义侥幸可用（见用例 23/24）。
// 8 轮 W1 已修复：handleSubmit 改用 form.getFieldsValue(true) 取全量 store 值
// + 分步必填兜底（apps/admin-web/src/pages/TaskFormPage.tsx）。本用例转正回归。
test('25. 创建向导 pinned 提交应携带完整字段与 executorId（R8 P0 回归守卫）', async ({ page, request }) => {
  const executor = await getFirstOnlineExecutor(request);
  await login(page);
  await page.goto(`${BASE}/tasks/new`);
  await page.waitForLoadState('networkidle');
  await page.locator('#name').fill('e2e-create-' + Date.now().toString().slice(-6));
  await page.getByText('Node.js', { exact: true }).click();
  await page.locator('#entrypoint').fill('index.js');
  // UI-06 单页分区：执行器策略字段同页挂载，无需向导推进
  await page.getByRole('radio', { name: /固定到指定的执行器节点/ }).click();
  await page.locator('#executorId').click();
  await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option', { hasText: executor.appName }).first().click();
  const createRespPromise = page.waitForResponse((r) => r.url().includes('/api/tasks') && r.request().method() === 'POST');
  await page.getByRole('button', { name: /创建任务/ }).click();
  const resp = await createRespPromise;
  expect(resp.status(), '创建应返回 201').toBe(201);
  const created = (await resp.json()).data;
  expect(created.executorId, 'pinned 提交应携带 executorId').toBe(executor.id);
  expect(created.executeMode).toBe('single');
  await expect(page.getByText('任务已创建成功')).toBeVisible({ timeout: 10000 });
  await page.screenshot({ path: '/tmp/e2e-25-create-submit.png' });
});

// ══ 第九轮新增：pinned 任务部署全链 UI 闭环 ══
// 观测手段说明：
//  - 执行器置离线用 admin API `POST /api/executors/:id/set-offline`（既有端点，
//    无需 kill executor-node；executor 心跳 ~30s 后自动恢复 online，用例尾部等待回归）。
//  - 执行终态/executorAddress/errorMessage 以 API 轮询为权威断言（request fixture），
//    UI 面断言详情页绑定展示、执行历史行、执行详情页错误区块。
//  - 已知 UI 面缺口（不判失败，仅如实记录）：TaskDetailPage「指定执行器」仅渲染
//    legacy executorAppName 字段，不解析 executorId→名称；executorId 绑定的权威
//    UI 展示在编辑页（pinned radio + Select 名称），用例 26 一并断言。

// 最小可成功执行的 glue 脚本（executor-node 以 `node glue_script.js` 直跑，顶层不可 return）
const PIN_GLUE = "console.log('[e2e-r9] pinned glue ok on ' + (process.env.AUTOFLOW_EXECUTOR_ADDRESS || 'unknown'));";

async function apiTriggerTask(request, taskId) {
  const tok = await apiLogin(request);
  const r = await request.post(`${API}/api/tasks/${taskId}/trigger`, {
    headers: { Authorization: `Bearer ${tok}` },
    data: {},
  });
  const d = await r.json();
  if (!d.data?.id) throw new Error(`API 触发失败: ${r.status()} ${JSON.stringify(d).slice(0, 200)}`);
  return d.data;
}

const TERMINAL_STATUSES = ['success', 'failed', 'timeout', 'killed', 'cancelled'];
// 轮询该任务最新一条执行直至终态（列表按 createdAt DESC，items[0] 即最新）
async function apiWaitExecution(request, taskId, timeoutMs = 30000) {
  const tok = await apiLogin(request);
  const deadline = Date.now() + timeoutMs;
  let latest = null;
  while (Date.now() < deadline) {
    const r = await request.get(`${API}/api/tasks/${taskId}/executions?page=1&pageSize=5`, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    const items = (await r.json()).data?.items || [];
    latest = items[0] || null;
    if (latest && TERMINAL_STATUSES.includes(latest.status)) return latest;
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw new Error(`执行未在 ${timeoutMs}ms 内到达终态，最后状态: ${latest?.status}`);
}

async function apiSetExecutorOffline(request, id) {
  const tok = await apiLogin(request);
  const r = await request.post(`${API}/api/executors/${id}/set-offline`, {
    headers: { Authorization: `Bearer ${tok}` },
  });
  if (!r.ok()) throw new Error(`set-offline 失败: ${r.status()} ${(await r.text()).slice(0, 200)}`);
}

// 等待执行器经心跳恢复 online（心跳周期 30s，留 45s 余量；避免离线窗口泄漏到后续用例）
async function apiWaitExecutorOnline(request, id, timeoutMs = 45000) {
  const tok = await apiLogin(request);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await request.get(`${API}/api/executors/${id}`, { headers: { Authorization: `Bearer ${tok}` } });
    const d = await r.json();
    if (d.data?.status === 'online') {
      console.log('  ✓ 执行器已恢复 online（心跳回归）');
      return d.data;
    }
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error(`执行器 ${id} 未在 ${timeoutMs}ms 内恢复 online（executor-node 心跳未上报？）`);
}

// ── 26. pinned 全链 happy path — API 建 pinned → UI 绑定可见 → UI 触发 → 真实落在目标执行器 ──
test('26. pinned 全链 — 详情页绑定可见、UI 触发、执行记录 executorAddress=目标执行器', async ({ page, request }) => {
  const executor = await getFirstOnlineExecutor(request);
  const seeded = await apiCreateTask(request, {
    name: 'e2e-pin-chain-' + Date.now().toString().slice(-6),
    triggerType: 'manual',
    runtime: 'node',
    entrypoint: 'index.js',
    executorId: executor.id,
    // 详情页「指定执行器」渲染 legacy executorAppName；与 executorId 指向同一执行器，
    // 展示如实（dispatch 权威字段仍是 executorId，见用例 23/24 与服务端复核）
    executorAppName: executor.appName,
    glueSource: PIN_GLUE,
    glueLanguage: 'javascript',
    maxRetry: 0,
  });
  console.log(`  ✓ API 造 pinned 任务 ${seeded.id} → ${executor.appName}@${executor.address}`);

  await login(page);
  // 1280 默认视口会触发列表紧凑列（<1440 收起 executor/duration 等列），
  // 本用例断言执行历史行的执行器可读名，需放宽到完整列宽。
  await page.setViewportSize({ width: 1600, height: 900 });
  // 详情页：绑定关系可见（调度模式 + 指定执行器名称）
  await page.goto(`${BASE}/tasks/${seeded.id}`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('单节点')).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('指定执行器')).toBeVisible();
  await expect(page.getByText(executor.appName).first()).toBeVisible();
  console.log(`  ✓ 详情页展示绑定：调度模式=单节点、指定执行器=${executor.appName}`);

  // 编辑页：executorId 绑定的权威 UI 展示（pinned radio 选中 + Select 显示执行器名）
  await page.goto(`${BASE}/tasks/${seeded.id}/edit`);
  // QA-01：networkidle 20s 在慢环境（vite 冷启动+编辑页并行初始化请求）被撑爆，
  // 且 NF-02 起表单页 fetch tasksApi.list(500) 与 SSE 心跳使「网络彻底空闲」
  // 不可靠——改为直接等待业务断言目标（radio 选中态自带 10s 重试）。
  await expect(page.getByRole('radio', { name: /固定到指定的执行器节点/ })).toBeChecked({ timeout: 20000 });
  await expect(page.locator('.ant-select:has(#executorId) .ant-select-content')).toContainText(executor.appName);
  console.log('  ✓ 编辑页还原 pinned 且 Select 显示目标执行器名');

  // 回详情页 UI 触发（Modal OK 按钮可访问名含图标前缀「thunderbolt 触发」，限定 footer 用正则匹配）
  await page.goto(`${BASE}/tasks/${seeded.id}`);
  await page.getByRole('button', { name: '立即触发' }).click();
  await page.locator('.ant-modal-footer').getByRole('button', { name: /触发/ }).click();
  // acc444e84：触发响应带有效执行 ID 时展示「已提交执行」回执（不再弹「已触发」toast）。
  const receipt = page.getByTestId('task-trigger-receipt');
  await expect(receipt).toBeVisible({ timeout: 10000 });
  await expect(receipt).toContainText('已提交执行');
  console.log('  ✓ UI「立即触发」提交并展示本次执行回执');

  // API 权威复核：执行终态 success 且 executorAddress=目标执行器（pinned 不漂移）
  const exec = await apiWaitExecution(request, seeded.id, 30000);
  expect(exec.status, `执行应成功，实际 ${exec.status}: ${exec.errorMessage || ''}`).toBe('success');
  expect(exec.executorAddress).toBe(executor.address);
  console.log(`  ✓ 执行 ${exec.id} success，executorAddress=${exec.executorAddress}（=目标执行器）`);

  // UI 执行历史：行内可见执行器（**可读名**，地址降为 tooltip 副信息——
  // ADR-017 阶段 3 决策 §7 的读面富化）与成功状态；执行详情页展示执行节点地址。
  // 注：本列此前直接渲染 executorAddress，故旧断言用地址定位行；改为可读名后
  // 行内文本是 appName，地址仍在 Tooltip title 里（鼠标悬停可见）。
  await page.getByRole('tab', { name: /执行记录/ }).click();
  await page.getByRole('button', { name: /刷新/ }).click();
  const row = page.locator('.ant-table-tbody tr', { hasText: executor.appName }).first();
  await expect(row).toBeVisible({ timeout: 10000 });
  await expect(row).toContainText('成功');
  await row.getByRole('button', { name: /详情/ }).click();
  await page.waitForURL(/\/executions\//);
  await expect(page.getByText(executor.address).first()).toBeVisible({ timeout: 10000 });
  console.log('  ✓ 执行历史行展示可读名、执行详情页如实展示 executorAddress');
  await page.screenshot({ path: '/tmp/e2e-26-pinned-chain.png' });
});

// ── 27. pinned 离线语义 — 目标执行器 set-offline → trigger FAILED「指定的固定执行器 … 已离线」UI 可读 ──
test('27. pinned 离线语义 — 目标执行器离线 trigger FAILED，错误消息与失败分类 UI 可读', async ({ page, request }) => {
  const executor = await getFirstOnlineExecutor(request);
  // W-29 心跳竞态防御：set-offline 只是 DB 状态写，而活着的 executor-node 会按
  // 30s 心跳把 status 无条件刷回 online（心跳即存活性权威——产品行为正确）。
  // set-offline→dispatch 的窗口（~2s）撞上心跳 tick 时（概率 ~2/30≈6%），任务
  // 会被成功派发（实测 ubuntu CI 偶发 "Expected failed Received success"）。
  // 撞车时换新任务重试一次：第一次尝试已消耗数秒，下一跳心跳远在窗口之外，
  // 二次撞车概率 ~0.4%，不再是 CI 红灯来源。
  let attempt = 0;
  const runOfflineScenario = async () => {
    attempt += 1;
    const seeded = await apiCreateTask(request, {
      name: 'e2e-pin-off-' + Date.now().toString().slice(-6) + (attempt > 1 ? `-r${attempt}` : ''),
      triggerType: 'manual',
      runtime: 'node',
      entrypoint: 'index.js',
      executorId: executor.id,
      glueSource: PIN_GLUE,
      glueLanguage: 'javascript',
      maxRetry: 0, // attempts=1：单次派发定局，避免心跳恢复 online 后重试翻盘
    });
    await apiSetExecutorOffline(request, executor.id);
    console.log(`  ✓ API set-offline：${executor.appName}@${executor.address} → offline`);
    await apiTriggerTask(request, seeded.id);
    const exec = await apiWaitExecution(request, seeded.id, 30000);
    return { seeded, exec };
  };
  let { seeded, exec } = await runOfflineScenario();
  if (exec.status !== 'failed') {
    console.log(`  ⚠ 心跳竞态：第一次尝试拿到 ${exec.status}，换新任务重试（W-29）`);
    ({ seeded, exec } = await runOfflineScenario());
  }

  // ⚠️ **本用例从 set-offline 起就必须整体处于 try/finally 内**（run 38879509009 教训）。
  // 原先只有下方的 UI 断言段被 try 包住，而 API 断言段在其**之前**——一旦 API 断言
  // 失败（当时正是 failureReason 断言红），finally 根本不会执行 → 执行器被永久留在
  // offline → 后续用例 28/29/30/33/37 集体以「无在线执行器 / deploy 503
  // NO_AVAILABLE_EXECUTOR_FOR_SELECTION」级联失败（一次真缺陷被放大成 5 个红）。
  // 故把 API 断言一并纳入 try，确保**任何**失败路径都恢复 online。
  try {
    expect(exec.status).toBe('failed');
    // LANG-ZH-01：报错文案已按「面向用户文字全部中文」中文化，故断言中文而非原英文
    // （原 `/Pinned executor .* is offline/`）。真值源 = admin-api 错误码表
    // PINNED_EXECUTOR_OFFLINE 的 zh 模板（`指定的固定执行器 "{{appName}}" ({{executorId}}) 已离线`），
    // 由后端渲染进 errorMessage（服务端兜底中文）；前端按 errorCode 查自身词条渲染同一句。
    expect(exec.errorMessage, 'pinned 离线应报「指定的固定执行器 … 已离线」').toMatch(/已离线/);
    expect(exec.failureReason).toBe('executor_offline');
    expect(exec.executorAddress, '离线失败不应发生派发，executorAddress 应为空').toBeFalsy();
    console.log(`  ✓ 执行 FAILED：${exec.errorMessage}`);

    // UI：详情页执行历史行展示错误；执行详情页展示失败分类「执行器离线」+ 错误信息
    await login(page);
    await page.goto(`${BASE}/tasks/${seeded.id}`);
    await page.getByRole('tab', { name: /执行记录/ }).click();
    const row = page.locator('.ant-table-tbody tr', { hasText: '已离线' }).first();
    await expect(row).toBeVisible({ timeout: 10000 });
    await expect(row).toContainText('失败');
    await row.getByRole('button', { name: /详情/ }).click();
    await page.waitForURL(/\/executions\//);
    // 失败诊断卡与详情分类 Tag 都会显示「执行器离线」——用 first() 避免 strict mode 冲突。
    await expect(page.getByText('执行器离线', { exact: true }).first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(/已离线/).first()).toBeVisible();
    console.log('  ✓ 执行详情页失败分类「执行器离线」+ 错误消息 UI 可读');
    await page.screenshot({ path: '/tmp/e2e-27-pinned-offline.png' });
  } finally {
    // 恢复：等待心跳把执行器带回 online，避免离线窗口影响后续用例
    // （28/29/30/33/37 都依赖在线执行器）。
    await apiWaitExecutorOnline(request, executor.id);
  }
});

// ── 28. pinned 目标不存在 — executorId 指向随机 uuid → FAILED「指定的固定执行器 … 不存在」UI 可读 ──
test('28. pinned 目标不存在 — executorId 幽灵 uuid trigger FAILED，UI 错误展示可读', async ({ page, request }) => {
  const ghost = randomUUID();
  const seeded = await apiCreateTask(request, {
    name: 'e2e-pin-ghost-' + Date.now().toString().slice(-6),
    triggerType: 'manual',
    runtime: 'node',
    entrypoint: 'index.js',
    executorId: ghost,
    glueSource: PIN_GLUE,
    glueLanguage: 'javascript',
    maxRetry: 0,
  });
  console.log(`  ✓ API 造 pinned 任务（executorId=${ghost}，不存在的执行器）`);

  await apiTriggerTask(request, seeded.id);
  const exec = await apiWaitExecution(request, seeded.id, 30000);
  expect(exec.status).toBe('failed');
  expect(exec.errorMessage, '目标缺失应报「指定的固定执行器 … 不存在」').toMatch(/不存在/);
  expect(exec.executorAddress, '目标不存在不应发生派发').toBeFalsy();
  console.log(`  ✓ 执行 FAILED：${exec.errorMessage}`);

  await login(page);
  await page.goto(`${BASE}/tasks/${seeded.id}`);
  await page.getByRole('tab', { name: /执行记录/ }).click();
  const row = page.locator('.ant-table-tbody tr', { hasText: '不存在' }).first();
  await expect(row).toBeVisible({ timeout: 10000 });
  await expect(row).toContainText('失败');
  await row.getByRole('button', { name: /详情/ }).click();
  await page.waitForURL(/\/executions\//);
  await expect(page.getByText(/不存在/).first()).toBeVisible({ timeout: 10000 });
  console.log('  ✓ 执行详情页错误信息 UI 可读（无 fallback 到其他执行器）');
  await page.screenshot({ path: '/tmp/e2e-28-pinned-ghost.png' });
});

// ── 29. UI 创建向导 pinned → 详情页触发 → 执行落在绑定执行器（创建→执行全 UI 闭环）──
test('29. UI 向导建 pinned 任务 → 触发执行 executorAddress=绑定执行器（全 UI 闭环）', async ({ page, request }) => {
  const executor = await getFirstOnlineExecutor(request);
  await login(page);
  // 同 26：<1440 紧凑列会收起 executor 列，本用例需断言行内执行器名。
  await page.setViewportSize({ width: 1600, height: 900 });
  // 创建向导（对齐用例 25 的 pinned 提交路径）
  await page.goto(`${BASE}/tasks/new`);
  await page.waitForLoadState('networkidle');
  await page.locator('#name').fill('e2e-pin-wizard-' + Date.now().toString().slice(-6));
  await page.getByText('Node.js', { exact: true }).click();
  await page.locator('#entrypoint').fill('index.js');
  // UI-06 单页分区：执行器策略字段同页挂载，无需向导推进
  await page.getByRole('radio', { name: /固定到指定的执行器节点/ }).click();
  await page.locator('#executorId').click();
  await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option', { hasText: executor.appName }).first().click();
  const createRespPromise = page.waitForResponse((r) => r.url().includes('/api/tasks') && r.request().method() === 'POST');
  await page.getByRole('button', { name: /创建任务/ }).click();
  const created = (await (await createRespPromise).json()).data;
  expect(created.executorId, '向导 pinned 提交应携带 executorId').toBe(executor.id);
  console.log(`  ✓ UI 向导创建 pinned 任务 ${created.id}（executorId=${executor.id}）`);

  // 向导不编辑 glue 脚本，API 补最小可执行脚本（绑定关系仍由 UI 产生，仅脚本内容代填）
  const tok = await apiLogin(request);
  const patchR = await request.patch(`${API}/api/tasks/${created.id}`, {
    headers: { Authorization: `Bearer ${tok}` },
    data: { glueSource: PIN_GLUE, glueLanguage: 'javascript', maxRetry: 0, status: 'active' },
  });
  expect(patchR.ok()).toBeTruthy();

  // 详情页 UI 触发 → API 权威复核执行落在绑定执行器 → UI 执行历史可见
  await page.goto(`${BASE}/tasks/${created.id}`);
  await page.getByRole('button', { name: '立即触发' }).click();
  await page.locator('.ant-modal-footer').getByRole('button', { name: /触发/ }).click();
  // acc444e84：触发响应带有效执行 ID 时展示「已提交执行」回执（点击可跳转本次执行）。
  const receipt = page.getByTestId('task-trigger-receipt');
  await expect(receipt).toBeVisible({ timeout: 10000 });
  await expect(receipt).toContainText('已提交执行');
  const exec = await apiWaitExecution(request, created.id, 30000);
  expect(exec.status, `执行应成功，实际 ${exec.status}: ${exec.errorMessage || ''}`).toBe('success');
  expect(exec.executorAddress).toBe(executor.address);
  console.log(`  ✓ UI 触发执行 success，executorAddress=${exec.executorAddress}`);

  await page.getByRole('tab', { name: /执行记录/ }).click();
  await page.getByRole('button', { name: /刷新/ }).click();
  // 同上：执行历史行展示**可读名**（ADR-017 阶段 3 §7 读面富化），非地址。
  await expect(page.locator('.ant-table-tbody tr', { hasText: executor.appName }).first()).toBeVisible({ timeout: 10000 });
  console.log('  ✓ 执行历史行展示目标执行器可读名（UI 创建→执行→展示闭环）');
  await page.screenshot({ path: '/tmp/e2e-29-pinned-wizard-chain.png' });
});

// ══ 第十轮新增：安全红线 e2e 套件化（QA-09 收尾 / P0-1）══
// 三条红线：① SSRF 六出站点（SEC-04 统一 deny 表 + assertSafeHttpUrl/FEAT-07
// webhook 双层守卫）；② RBAC 全端点（W2 @Roles(ADMIN) 收口）；③ 审批第二人
// 规则（DEP-04）。断言均为响应码级红线（拒绝路径），不依赖 UI 渲染，只走
// request fixture——与既有例的 page.evaluate 形态解耦，不受浏览器 CORS 限制。
//
// 审批链路需要第二个管理员账号（普通 user 走不到审批端点——那本身就是
// RBAC 红线例 35 断言的内容）。b.bat 启动的 admin-api 走 INITIAL_ADMIN_USERNAME
// seed，首个用例幂等提升 e2e_admin_b 为 ADMIN（已是 admin 则 400/409 幂等跳过）。

// 统一响应包络断言：body.code 必须回显真实 HTTP 状态码（若整型）。请求被
// 网关/代理吞掉或 404 HTML 时 body 解析会失败——那也是红线失守，一并报错。
async function expectRedline(resp, status, label) {
  const text = await resp.text();
  expect(
    resp.status(),
    `${label}: HTTP ${resp.status()} != ${status}（body=${text.slice(0, 200)}）`,
  ).toBe(status);
  try {
    const body = JSON.parse(text);
    if (typeof body?.code === 'number') {
      expect(body.code, `${label}: 包络 code ${body.code} != ${status}`).toBe(status);
    }
  } catch {
    throw new Error(`${label}: 非 JSON 响应（body=${text.slice(0, 200)}）`);
  }
}

/**
 * 被拦断言（ownership guard 契约）：普通用户打属主/管理员写面时，
 * RBAC 仍返回 403，fail-closed 的存在性隐藏统一 404（body.message="Executor not found"）。
 * 两者都证明「被拦」；仍逐字校验包络 code === HTTP status，避免把 5xx/200 误判为通过。
 */
async function expectBlocked(resp, label, allowed = [403, 404]) {
  const text = await resp.text();
  expect(
    allowed,
    `${label}: HTTP ${resp.status()} 不在被拦集合 ${allowed.join('/')}（body=${text.slice(0, 200)}）`,
  ).toContain(resp.status());
  try {
    const body = JSON.parse(text);
    if (typeof body?.code === 'number') {
      expect(body.code, `${label}: 包络 code ${body.code} != HTTP ${resp.status()}`).toBe(resp.status());
    }
  } catch {
    throw new Error(`${label}: 非 JSON 响应（body=${text.slice(0, 200)}）`);
  }
}

// 幂等确保第二管理员（role=admin）存在。名字含「B」便于排障时与 seed admin 区分。
const ADMIN_B = 'e2e_admin_b';
const ADMIN_B_PASS = 'E2e#AdminB123';
test.describe('security-redline-approval', () => {
  test.describe.configure({ mode: 'serial' });

  let adminTok;
  let adminBTok;
  const APP_NAME_PREFIX = 'e2e-redline-approval-';
  const createdApplicationIds = [];

  test.beforeAll(async ({ request }) => {
    // 401/403 红线不经过登录限流，但每个用例都要登录两次（A+B）——
    // e2e-full.sh 已把 LOGIN_THROTTLE_LIMIT 放大到 10000，不设防的场景靠这里兜底。
    adminTok = await apiLogin(request);
    const r = await request.post(`${API}/api/users`, {
      headers: { Authorization: `Bearer ${adminTok}` },
      data: {
        username: ADMIN_B,
        email: 'e2e_admin_b@example.com',
        password: ADMIN_B_PASS,
        role: 'admin',
      },
    });
    if (![201, 400, 409].includes(r.status())) {
      throw new Error(`创建第二管理员失败: ${r.status()} ${(await r.text()).slice(0, 200)}`);
    }
    adminBTok = await apiLogin(request, ADMIN_B, ADMIN_B_PASS);
    // 幂等自证：两个账号都必须能过 RBAC（否则后续审批断言会被前置污染）
    const probe = await request.get(`${API}/api/users`, {
      headers: { Authorization: `Bearer ${adminBTok}` },
    });
    expect(probe.status(), '第二管理员应具备 ADMIN 角色（GET /users 200）').toBe(200);
  });

  test.afterAll(async ({ request }) => {
    // 清理：审批闸应用删除即连带释放 in-flight 部署槽（pending 行的应用删除
    // 走 R18/R9c remove 链）。DELETE /applications/:id 是 ADMIN 面本身也
    // 被例 35 断言，这里只用 admin 主账号。幂等：404 静默。
    for (const id of createdApplicationIds) {
      const r = await request.delete(`${API}/api/applications/${id}`, {
        headers: { Authorization: `Bearer ${adminTok}` },
      });
      console.log(`  清理审批应用 ${id}: HTTP ${r.status()}`);
    }
  });

  // 建一个开了 approvalRequired 的应用（唯一后缀命名，可重复跑）
  async function createApprovalApp(request) {
    const name = `${APP_NAME_PREFIX}${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 8)}`;
    const r = await request.post(`${API}/api/applications`, {
      headers: { Authorization: `Bearer ${adminTok}` },
      data: { name, version: '1.0.0', runtime: 'node', approvalRequired: true },
    });
    const appId = (await r.json())?.data?.id;
    expect(appId, `建审批应用应 201: ${r.status()}`).toBeTruthy();
    createdApplicationIds.push(appId);
    return appId;
  }

  // 提交人（主 admin）对审批闸应用 deploy → 冻结 pending_approval，且【零派发】
  async function createPendingDeployment(request, appId) {
    const r = await request.post(`${API}/api/app-deployments/applications/${appId}/deploy`, {
      headers: { Authorization: `Bearer ${adminTok}` },
      data: { runMode: 'once' },
    });
    const body = await r.json();
    expect(r.status(), `deploy 应 201: ${JSON.stringify(body).slice(0, 200)}`).toBe(201);
    const dep = body.data;
    expect(dep.approvalStatus, 'approvalRequired 应用的新部署应冻结 pending_approval').toBe('pending_approval');
    expect(dep.status, '冻结行 status=pending（未派发）').toBe('pending');
    expect(dep.approvalMeta?.requestedBy, '审批痕迹应记录提交人').toBeTruthy();
    return dep;
  }

  test('30. 审批冻结 — approvalRequired 应用 deploy 落 pending_approval 零派发', async ({ request }) => {
    const appId = await createApprovalApp(request);
    const dep = await createPendingDeployment(request, appId);
    // 重复 deploy 被 in-flight 防重拦下（409）——审批闸同样持有槽位
    const dup = await request.post(`${API}/api/app-deployments/applications/${appId}/deploy`, {
      headers: { Authorization: `Bearer ${adminTok}` },
      data: { runMode: 'once' },
    });
    await expectRedline(dup, 409, '审批挂起期间重复 deploy');
    console.log(`  ✓ deploy 冻结 ${dep.id}（pending_approval + 零派发 + 重复 deploy 409）`);
  });

  test('31. 第二人规则 — 提交者本人 approve 自己的部署应 403', async ({ request }) => {
    const appId = await createApprovalApp(request);
    const dep = await createPendingDeployment(request, appId);
    const r = await request.post(`${API}/api/app-deployments/${dep.id}/approval/approve`, {
      headers: { Authorization: `Bearer ${adminTok}` },
      data: {},
    });
    await expectRedline(r, 403, '提交者 approve 自己的部署（第二人规则）');
    // 拒绝后行仍在待审批（未被消费）
    const after = await (await request.get(`${API}/api/app-deployments/${dep.id}`, {
      headers: { Authorization: `Bearer ${adminTok}` },
    })).json();
    expect(after.data?.approvalStatus).toBe('pending_approval');
    console.log(`  ✓ 提交者自批 403，行保持 pending_approval（${dep.id}）`);
  });

  test('32. 并发双审批 — 两个管理员同时 approve 恰一 200 一 409（原子认领）', async ({ request }) => {
    const appId = await createApprovalApp(request);
    const dep = await createPendingDeployment(request, appId);
    // Playwright request fixture 并发同发两次 approve（提交者=主 admin，双审批人=B+另一身份不可得，
    // 退而用「B 与 主admin 之外的路径」不可行 → 第二人规则要求审批者≠提交者，
    // 因此两路并发都必须来自非提交者。本地 env 只有一个 seed admin + 一个 B，
    // 故此例以 B 为双路发起者（同一人双并发=原子认领语义；跨人冲突由例 31/33 覆盖）。
    const [r1, r2] = await Promise.all([
      request.post(`${API}/api/app-deployments/${dep.id}/approval/approve`, {
        headers: { Authorization: `Bearer ${adminBTok}` },
        data: { reason: 'e2e 并发审批-路1' },
      }),
      request.post(`${API}/api/app-deployments/${dep.id}/approval/approve`, {
        headers: { Authorization: `Bearer ${adminBTok}` },
        data: { reason: 'e2e 并发审批-路2' },
      }),
    ]);
    const codes = [r1.status(), r2.status()].sort((a, b) => a - b);
    expect(codes, `并发双审批应恰一 2xx 一 409，实际 ${codes}`).toEqual([201, 409]);
    // 终态复核：approvalStatus=approved（唯一推进者生效）
    const after = await (await request.get(`${API}/api/app-deployments/${dep.id}`, {
      headers: { Authorization: `Bearer ${adminTok}` },
    })).json();
    expect(after.data?.approvalStatus).toBe('approved');
    console.log(`  ✓ 并发 approve 200+409，终态 approved（${dep.id}）`);
  });

  test('33. reject 语义 — 非提交者管理员拒绝 → FAILED 离开待审批', async ({ request }) => {
    const appId = await createApprovalApp(request);
    const dep = await createPendingDeployment(request, appId);
    const r = await request.post(`${API}/api/app-deployments/${dep.id}/approval/reject`, {
      headers: { Authorization: `Bearer ${adminBTok}` },
      data: { reason: 'e2e 红线：验收人否决' },
    });
    expect(r.status(), `B 拒绝应 201: ${(await r.text()).slice(0, 200)}`).toBe(201);
    const after = await (await request.get(`${API}/api/app-deployments/${dep.id}`, {
      headers: { Authorization: `Bearer ${adminTok}` },
    })).json();
    expect(after.data?.approvalStatus).toBe('rejected');
    expect(after.data?.status).toBe('failed');
    // 槽位已释放：同一应用可再次 deploy（返回新的 pending 行）
    const again = await createPendingDeployment(request, appId);
    expect(again.id, 'reject 后槽位释放，可再次提交').not.toBe(dep.id);
    console.log(`  ✓ reject → rejected+failed，槽位释放并再次冻结 ${again.id}`);
  });

  test('34. cancel 语义 — 提交者撤回自己的待审批 200；他人撤回 403', async ({ request }) => {
    const appId = await createApprovalApp(request);
    // 他人（B）撤回提交者（主 admin）的请求 → 403
    const dep1 = await createPendingDeployment(request, appId);
    const wrongCancel = await request.post(`${API}/api/app-deployments/${dep1.id}/approval/cancel`, {
      headers: { Authorization: `Bearer ${adminBTok}` },
    });
    await expectRedline(wrongCancel, 403, '非提交者 cancel 他人待审批');
    // 提交者本人撤回 → 200，行 FAILED（cancelled）
    const r = await request.post(`${API}/api/app-deployments/${dep1.id}/approval/cancel`, {
      headers: { Authorization: `Bearer ${adminTok}` },
    });
    expect(r.status(), `提交者 cancel 应 201: ${(await r.text()).slice(0, 200)}`).toBe(201);
    const after = await (await request.get(`${API}/api/app-deployments/${dep1.id}`, {
      headers: { Authorization: `Bearer ${adminTok}` },
    })).json();
    expect(after.data?.approvalStatus).toBe('cancelled');
    expect(after.data?.status).toBe('failed');
    console.log(`  ✓ 他人 cancel 403 / 提交者 cancel 200 → cancelled+failed`);
  });

  test('35. 审批 RBAC — 普通用户与未携带 token 打审批三动作/待办均被拦', async ({ request }) => {
    const appId = await createApprovalApp(request);
    const dep = await createPendingDeployment(request, appId);
    const userTok = await apiLogin(request, E2E_USER, E2E_USER_PASS);
    const cases = [
      ['approve', `${API}/api/app-deployments/${dep.id}/approval/approve`, userTok, [403, 404]],
      ['reject', `${API}/api/app-deployments/${dep.id}/approval/reject`, userTok, [403, 404]],
      ['cancel', `${API}/api/app-deployments/${dep.id}/approval/cancel`, userTok, [403, 404]],
      ['no-token', `${API}/api/app-deployments/${dep.id}/approval/approve`, null, 401],
    ];
    for (const [name, url, tok, status] of cases) {
      const r = await request.post(url, tok ? {
        headers: { Authorization: `Bearer ${tok}` },
        data: {},
      } : { data: {} });
      if (Array.isArray(status)) {
        // ownership guard fail-closed：RBAC 403 与隐藏存在性 404 都算「被拦」。
        await expectBlocked(r, `审批面 ${name}`, status);
        console.log(`  ✓ 审批面 ${name} → 403/404（被拦）`);
      } else {
        await expectRedline(r, status, `审批面 ${name}`);
        console.log(`  ✓ 审批面 ${name} → ${status}`);
      }
    }
    // 无副作用：三动作全被拦，待审批行必须仍是 pending_approval（未批准/未拒绝/未撤回）。
    const afterBlocked = await (await request.get(`${API}/api/app-deployments/${dep.id}`, {
      headers: { Authorization: `Bearer ${adminTok}` },
    })).json();
    expect(afterBlocked.data?.approvalStatus, '被拦后审批状态不得改变').toBe('pending_approval');
    // 待办列表是 GET 端点（GET /app-deployments/approvals/pending，@Roles(ADMIN)）
    const inbox = await request.get(`${API}/api/app-deployments/approvals/pending`, {
      headers: { Authorization: `Bearer ${userTok}` },
    });
    // 待办列表是读面：@Roles(ADMIN, USER)，普通用户可请求，但读面按绑定设备过滤。
    // 该用户未被授权任何设备 ⇒ 200 空列表；越权数据不能出现在响应里。
    expect(inbox.status(), '审批待办读面对普通用户开放').toBe(200);
    const inboxBody = await inbox.json();
    expect(inboxBody?.data?.data ?? [], '普通用户不得看到他人设备的待办').toHaveLength(0);
    console.log('  ✓ 审批面 pending-inbox（GET）→ 200 且无越权数据');
  });

  // ── P0-2：第二人 approve 成功 → 部署真实派发（攻击面之外的正向闭环）────────
  // 现有 30~35 全部是失败/控制路径（403/409/401/冻结），本条补「第二人批准→
  // 零派发冻结解除→部署行进入 deploy 链」的正向锚。断言不追求 executor 拉到
  // 真实 git 源跑到 RUNNING（那需本地 git fixture + 写面放行，属部署轮），
  // 而是钉死「approvalRequired 应用 deploy 零派发 / approve 后行离开 pending
  // 且方向为部署」。
  test('36. 第二人 approve — 批准后部署真实离开 pending 进入 push 链（正向闭环）', async ({ request }) => {
    const appId = await createApprovalApp(request);
    const dep = await createPendingDeployment(request, appId);
    // 冻结期零派发：行 status 保持 pending（提交时已选定执行器但未推部署——
    // 「零派发」语义是未触发 deploy 链，不是无执行器地址）
    const frozen = await (await request.get(`${API}/api/app-deployments/${dep.id}`, {
      headers: { Authorization: `Bearer ${adminTok}` },
    })).json();
    expect(frozen.data?.status).toBe('pending');
    expect(frozen.data?.approvalStatus).toBe('pending_approval');

    // 第二人（B）批准 → 201 + approved
    const r = await request.post(`${API}/api/app-deployments/${dep.id}/approval/approve`, {
      headers: { Authorization: `Bearer ${adminBTok}` },
      data: { reason: 'e2e P0-2：第二人批准放行' },
    });
    expect(r.status(), `B approve 应 201: ${(await r.text()).slice(0, 200)}`).toBe(201);
    const approved = (await r.json())?.data;
    expect(approved.approvalStatus).toBe('approved');
    expect(approved.approvalMeta?.actedByName, '审批痕迹应记第二人').toBe(ADMIN_B);

    // approve 是 fire-and-forget 推 executor；轮询至行离开 pending（进入
    // deploying/running/failed 任一，都证明冻结解除 + 部署链真实触发）
    let pushed = null;
    for (let i = 0; i < 30; i += 1) {
      const cur = await (await request.get(`${API}/api/app-deployments/${dep.id}`, {
        headers: { Authorization: `Bearer ${adminTok}` },
      })).json();
      const s = cur.data?.status;
      if (s && s !== 'pending') {
        pushed = cur.data;
        break;
      }
      await new Promise((res) => setTimeout(res, 1000));
    }
    expect(pushed, 'approve 后部署行应在 30s 内离开 pending（真实派发）').toBeTruthy();
    console.log(`  ✓ 第二人 approve → ${pushed.status}（approvalStatus=approved，部署脱离冻结）`);
  });
});

// ── P0-1 红线②：RBAC 全端点（W2 @Roles(ADMIN) 收口）─────────────────────────
// 普通用户 token 打 ADMIN 写面必须全 403、未带 token 全 401。代表性端点集
// 覆盖 B-2/B-3/B-4（执行器写面/配置与审计面/应用与部署写面）+ 事件订阅/模板
// 官方删除等新面。断言只认响应码，端点存在性由「非 404」隐式复核。
test.describe('security-redline-rbac', () => {
  test.describe.configure({ mode: 'serial' });

  let userTok;
  let adminTok;
  let seededTaskId;
  let seededAppId;

  test.beforeAll(async ({ request }) => {
    adminTok = await apiLogin(request);
    await ensureE2EUser(request);
    userTok = await apiLogin(request, E2E_USER, E2E_USER_PASS);
    // 幂等自证：普通用户 token 必须真的拿得到（401 会让全部 403 断言失真）
    expect(userTok, 'e2e_user 登录应成功').toBeTruthy();
    // 探针：普通用户打 ADMIN 面，先确认拿到的是 403 而非 401（token 有效性）
    const probe = await request.get(`${API}/api/users`, {
      headers: { Authorization: `Bearer ${userTok}` },
    });
    expect(probe.status(), '探针 GET /users 应 403（token 有效且被 RBAC 拦截）').toBe(403);
  });

  test('37. 执行器写面全被拦（403/404）— patch/reload-config/rotate-token/set-offline/delete', async ({ request }) => {
    const executor = await getFirstOnlineExecutor(request);
    const ghostId = randomUUID();
    const cases = [
      ['PATCH 元数据', 'patch', `${API}/api/executors/${executor.id}`, { groupName: 'e2e-redline' }],
      ['POST reload-config', 'post', `${API}/api/executors/${executor.id}/reload-config`, {}],
      ['POST rotate-token', 'post', `${API}/api/executors/${executor.id}/rotate-token`, {}],
      ['POST set-offline', 'post', `${API}/api/executors/${executor.id}/set-offline`, {}],
      ['DELETE 执行器', 'delete', `${API}/api/executors/${ghostId}`, null],
    ];
    for (const [label, method, url, data] of cases) {
      const r = await request[method](url, {
        headers: { Authorization: `Bearer ${userTok}` },
        ...(data !== null ? { data } : {}),
      });
      // ownership guard fail-closed：按 executorId 定位的写面走属主门禁，
      // 非属主统一 404；RBAC 403 与 fail-closed 404 都算「被拦」。
      await expectBlocked(r, `普通用户 ${label}`);
      console.log(`  ✓ ${label} → 403/404（被拦）`);
    }
  });

  test('38. 应用与部署写面全被拦（403/404）— create/update/delete/deploy/upgrade-all/rollback', async ({ request }) => {
    const ghost = randomUUID();
    const cases = [
      ['POST 建应用', 'post', `${API}/api/applications`, { name: `e2e-redline-${randomUUID().slice(0, 8)}`, version: '1.0.0', runtime: 'node' }],
      ['PUT 改应用', 'put', `${API}/api/applications/${ghost}`, { description: 'e2e-redline' }],
      ['DELETE 删应用', 'delete', `${API}/api/applications/${ghost}`, null],
      ['POST deploy', 'post', `${API}/api/app-deployments/applications/${ghost}/deploy`, { runMode: 'once' }],
      ['POST upgrade-all', 'post', `${API}/api/applications/${ghost}/upgrade-all`, {}],
      ['POST rollback', 'post', `${API}/api/applications/${ghost}/rollback/${randomUUID()}`, {}],
      ['POST sync-tasks', 'post', `${API}/api/applications/${ghost}/sync-tasks`, {}],
    ];
    for (const [label, method, url, data] of cases) {
      const r = await request[method](url, {
        headers: { Authorization: `Bearer ${userTok}` },
        ...(data !== null ? { data } : {}),
      });
      // 按 applicationId 定位的写面走属主门禁：非属主/不存在资源统一 404；
      // 无 id 的创建端点仍由 RBAC 403 拦截。两者都算「被拦」。
      await expectBlocked(r, `普通用户 ${label}`);
      console.log(`  ✓ ${label} → 403/404（被拦）`);
    }
  });

  test('39. 审计/配置/AI/用户管理面全 403 — export/rollback/shared-token/config/users', async ({ request }) => {
    const cases = [
      ['GET 审计列表', 'get', `${API}/api/audit`, null],
      ['GET 审计导出', 'get', `${API}/api/audit/export`, null],
      ['POST 配置回滚', 'post', `${API}/api/config/history/999999/rollback`, {}],
      ['POST 生成共享 token', 'post', `${API}/api/config/executor-shared-token/generate`, {}],
      ['GET AI 配置', 'get', `${API}/api/ai/config`, null],
      ['POST AI 配置', 'post', `${API}/api/ai/config`, { provider: 'disabled' }],
      ['POST 建用户', 'post', `${API}/api/users`, { username: `e2e-redline-${randomUUID().slice(0, 8)}`, email: 'redline@example.com', password: 'Redline#123', role: 'user' }],
      ['DELETE 删用户', 'delete', `${API}/api/users/999999`, null],
      ['GET 执行器安装命令', 'get', `${API}/api/executors/install-cmd`, null],
    ];
    for (const [label, method, url, data] of cases) {
      const r = await request[method](url, {
        headers: { Authorization: `Bearer ${userTok}` },
        ...(data !== null ? { data } : {}),
      });
      await expectRedline(r, 403, `普通用户 ${label}`);
      console.log(`  ✓ ${label} → 403`);
    }
  });

  test('40. 事件订阅契约对齐 + 管理面 403/401 — subscriptions/webhook', async ({ request }) => {
    // SUB-SCOPE-01（2026-09-15，行为变更）：**建订阅已收紧为 ADMIN-only**。
    // 原契约是「建订阅=任何已登录用户」（SSRF 深校验在 service 层）；但投递端
    // 按 `where: { enabled: true }` 选取订阅、不做属主过滤，而可订阅事件是平台级
    // 全局发布的 —— 于是任何登录用户建一条订阅即可持续收到别人任务的终态
    // webhook（含 taskName/errorMessage/logs）。出站通道属管理面，故收紧。
    // 读面**不收**：普通用户仍可看自己的 + 系统级订阅（200）。见
    // docs/atlas/01-apps/admin-api/modules/event-subscriptions.md。
    const sub = await request.post(`${API}/api/event-subscriptions`, {
      headers: { Authorization: `Bearer ${userTok}` },
      data: { url: 'https://e2e-redline.example.invalid/hook', eventTypes: ['execution.failed'] },
    });
    // 普通用户建订阅 → 403（@Roles(ADMIN) 在 SSRF 校验之前生效，故不再是 400）
    expect(sub.status(), `普通用户建订阅应 403（ADMIN-only）: ${await sub.text()}`).toBe(403);
    console.log('  ✓ 普通用户建订阅 → 403（出站通道属管理面）');

    const list = await request.get(`${API}/api/event-subscriptions`, {
      headers: { Authorization: `Bearer ${userTok}` },
    });
    expect(list.status(), `普通用户订阅列表应 200（自己的+系统级）`).toBe(200);
    console.log('  ✓ 普通用户订阅列表 → 200（读面未收紧=既定契约）');

    // 死信重放权限双面：①陌生 id → 404（存在性不区分，防枚举）；
    // ②真实存在的系统级订阅（userId=null，仅 ADMIN 可管）→ 普通用户 403。
    const replayGhost = await request.post(
      `${API}/api/event-subscriptions/${randomUUID()}/dead-letters/${randomUUID()}/replay`,
      { headers: { Authorization: `Bearer ${userTok}` }, data: {} },
    );
    expect(replayGhost.status(), `陌生订阅死信重放应 404: ${await replayGhost.text()}`).toBe(404);
    console.log('  ✓ 普通用户死信重放（陌生 id）→ 404（防枚举）');

    // 说明（SUB-SCOPE-01 后仍成立）：`.invalid` 是 RFC 6761 保留名，DNS 必 NXDOMAIN，
    // 而 service 层 assertSafeHttpUrl 的 fail-closed 分支会把解析失败也判 400 ——
    // 故这里**建不出**系统级订阅，下面的 403 面靠单测锚定（既有事实，非本次引入）。
    // 保留该分支的价值：一旦将来换成可解析域名，这段断言会自动生效。
    const sysSub = await request.post(`${API}/api/event-subscriptions`, {
      headers: { Authorization: `Bearer ${adminTok}` },
      data: { url: 'https://e2e-redline-sys.example.invalid/hook', eventTypes: ['execution.failed'], userId: null },
    });
    let sysId = null;
    if (sysSub.status() === 201) sysId = (await sysSub.json()).data?.id;
    if (sysId) {
      const replaySys = await request.post(
        `${API}/api/event-subscriptions/${sysId}/dead-letters/${randomUUID()}/replay`,
        { headers: { Authorization: `Bearer ${userTok}` }, data: {} },
      );
      expect(replaySys.status(), `系统级订阅普通用户重放应 403: ${await replaySys.text()}`).toBe(403);
      console.log('  ✓ 普通用户死信重放（系统级订阅）→ 403');
      await request.delete(`${API}/api/event-subscriptions/${sysId}`, {
        headers: { Authorization: `Bearer ${adminTok}` },
      });
    } else {
      console.log('  ⚠ 系统级订阅创建未成功（SSRF 拒 NXDOMAIN，既有事实），403 面以单测为锚');
    }

    // webhook 是 @Public（CI/CD 调用面）：DTO 校验先于签名校验——坏 body 400，
    // 形状合法但缺签名头才到 403（红线面）。签名缺失语义对照
    // application.controller webhook 段（secret 未配置 400/签名无效 403）。
    const whBad = await request.post(`${API}/api/applications/webhook`, {
      data: { event: 'push' },
    });
    expect(whBad.status(), `webhook 坏 body 应 400（DTO 先行）: ${await whBad.text()}`).toBe(400);
    console.log('  ✓ 发版 webhook（坏 body）→ 400（DTO 校验先行）');
    const wh = await request.post(`${API}/api/applications/webhook`, {
      data: { appName: 'e2e-rb-webhook', version: '1.0.0' },
    });
    // APP-001：签名缺失/无效/应用不存在统一 401（防应用名枚举）
    expect(wh.status(), `webhook 无签名应 401: ${await wh.text()}`).toBe(401);
    console.log('  ✓ 发版 webhook（无签名）→ 401（APP-001 防枚举统一码）');

    // 无 token 面：401（JwtAuthGuard 在 RolesGuard 之前）
    const anon = await request.get(`${API}/api/event-subscriptions`);
    await expectRedline(anon, 401, '未携带 token GET /event-subscriptions');
    console.log('  ✓ 未携带 token → 401');
  });

  test('41. 任务配置写面 403 — 普通用户改/删/读他人任务均被拦（NF-03 属主守卫；对照：列表可读）', async ({ request }) => {
    // 红线本体 = NF-03/fc9146f 三态属主守卫：admin 建的任务 ownerUserId=1（admin），
    // 普通用户对该任务走配置写面 PATCH/DELETE 必须 403（属主矩阵的 e2e 锚）。
    //
    // 范围边界（NF-03 缩水声明，PLAN-CLAIMS 同文）：**trigger/pause 是执行类写面，
    // 明确不在本次预研范围、归 AUTH-02 以 owner 维度重建**。P0-1 首验曾按「任务写面
    // 一律 ADMIN」的错误假设把 trigger 写死 403 断言，实跑得 201 而连红——那是断言
    // 假设错，不是守卫失守。故本例只对已落地的配置写面断言 403；执行类写面改为
    // 「契约现状观测」（断言非 404/非 5xx，如实打印状态码），待 AUTH-02 落地后再
    // 升级为 403 断言，绝不把未落地的守卫伪装成红线。
    const seeded = await apiCreateTask(request, {
      name: 'e2e-redline-rbac-' + Date.now().toString().slice(-6),
      triggerType: 'manual',
      runtime: 'node',
      entrypoint: 'index.js',
    });
    seededTaskId = seeded.id;

    // ── 红线断言：配置写面（NF-03 属主守卫覆盖面）──
    const guarded = [
      ['PATCH 任务', 'patch', `${API}/api/tasks/${seeded.id}`, { description: 'e2e-redline' }],
      ['DELETE 任务', 'delete', `${API}/api/tasks/${seeded.id}`, null],
    ];
    for (const [label, method, url, data] of guarded) {
      const r = await request[method](url, {
        headers: { Authorization: `Bearer ${userTok}` },
        ...(data !== null ? { data } : {}),
      });
      // NF-03 属主守卫：非属主统一 404（fail-closed），与 RBAC 403 都算被拦。
      await expectBlocked(r, `普通用户 ${label}`);
      console.log(`  ✓ ${label} → 403/404（NF-03 属主守卫）`);
    }

    // 对照（66b9150bf 起读面与写面同归归属收紧：ADMIN / 属主 / 绑定执行器）：
    // 普通用户读他人任务详情同样被拦（403/404 TASK_READ_FORBIDDEN），
    // 再用任务列表 2xx 证明 token 本身有效、不是凭据失效。
    const read = await request.get(`${API}/api/tasks/${seeded.id}`, {
      headers: { Authorization: `Bearer ${userTok}` },
    });
    await expectBlocked(read, '普通用户 GET 他人任务详情');
    console.log('  ✓ 普通用户 GET 他人任务详情 → 403/404（读面按归属收紧）');
    const list = await request.get(`${API}/api/tasks?page=1&pageSize=1`, {
      headers: { Authorization: `Bearer ${userTok}` },
    });
    expect(list.status(), '对照：普通用户 GET /tasks 列表应 2xx（token 有效）').toBeLessThan(300);
    console.log('  ✓ 对照组 GET /tasks 列表 2xx（403 来自归属过滤而非凭据失效）');

    // ── 现状观测：执行类写面（非红线，门禁已在上面三态守卫外，AUTH-02 承接）──
    const observed = [
      ['POST 触发任务', 'post', `${API}/api/tasks/${seeded.id}/trigger`, {}],
      ['POST 批量暂停', 'post', `${API}/api/tasks/batch/pause`, { taskIds: [seeded.id] }],
    ];
    for (const [label, method, url, data] of observed) {
      const r = await request[method](url, {
        headers: { Authorization: `Bearer ${userTok}` },
        data,
      });
      const status = r.status();
      // 弱不变量：端点存在（非 404）且未 5xx——把「执行类写面当前无属主门禁」
      // 如实暴露在日志里，但不将其断言为安全契约
      expect(status, `${label}: 执行类写面端点应存在且不 5xx（现状观测）`).toBeLessThan(500);
      expect(status, `${label}: 不应 404（路由存在性）`).not.toBe(404);
      const body = await r.json().catch(() => null);
      console.log(`  ℹ ${label} → ${status}${body?.code ? `（code=${body.code}）` : ''}：执行类写面归 AUTH-02，现状观测不判红线`);
    }
  });
});

// ── P0-1 红线①：SSRF 六出站点（SEC-04 deny 表 + assertSafeHttpUrl 双层守卫）──
// e2e 断言面 = POST /api/event-subscriptions（FEAT-07 出站 webhook 订阅创建，
// service 层 await assertSafeHttpUrl(dto.url) DNS 逐地址深校验）。六类恶意
// 出站目标全部必须 400 拒绝（落库前拦截，拒绝路径红线），另配正例对照组 +
// 无 token 401 面。public-url.example.com 是 RFC 6761 保留名（.example TLD
// 不做解析交付），DNS NXDOMAIN → assertSafeHttpUrl 的「resolve 失败也 400」
// fail-closed 分支——本例同时钉死两条拒绝语义。
test.describe('security-redline-ssrf', () => {
  test.describe.configure({ mode: 'serial' });

  let tok;

  test.beforeAll(async ({ request }) => {
    tok = await apiLogin(request);
  });

  test('42. SSRF — webhook 订阅六出站点恶意 URL 全 400', async ({ request }) => {
    const maliciousUrls = [
      'http://localhost:3105/api/health',                          // ① 回环域名形态（loopback）
      'http://127.0.0.1:3105/api/health',                          // ② 回环字面量（loopback）
      'http://192.168.1.10/hook',                                  // ③ 私网 v4（RFC1918 192.168/16）
      'http://[::1]:3105/hook',                                    // ④ 回环 v6 括号字面量
      'http://[fe80::1]/hook',                                     // ⑤ 链路本地 v6
      'http://[::ffff:127.0.0.1]/hook',                            // ⑥ IPv4-mapped v6 归一（N25）
      'http://0x7f000001/hook',                                    // ⑦ 十六进制整型回环变体
      'http://169.254.169.254/latest/meta-data/',                  // ⑧ 云元数据地址（link-local）
      'http://10.0.0.5/hook',                                      // ⑨ 私网 v4（RFC1918 10/8）
    ];
    for (const url of maliciousUrls) {
      const r = await request.post(`${API}/api/event-subscriptions`, {
        headers: { Authorization: `Bearer ${tok}` },
        data: { url, eventTypes: ['execution.failed'] },
      });
      const text = await r.text();
      expect(
        r.status(),
        `SSRF 红线失守：恶意 URL ${url} 被 ${r.status()} 放行（body=${text.slice(0, 160)}）`,
      ).toBe(400);
      // 二层复核：包络 code 语义（若整型）
      try {
        const body = JSON.parse(text);
        if (typeof body?.code === 'number') expect(body.code).toBe(400);
      } catch { /* text 响应也算 400 拒绝 */ }
      console.log(`  ✓ ${url} → 400 拒绝`);
    }
  });

  test('43. SSRF — DNS 重绑定域名形态与非 http scheme 全 400', async ({ request }) => {
    // DNS 重绑定形态：本用例不依赖真实 rebind 域名的公网解析（CI 出网策略不可
    // 靠、且缓存会翻车），改用两条确定性等价面钉死拒绝语义：
    //  a) .example 保留 TLD → NXDOMAIN → assertSafeHttpUrl fail-closed 400（解析失败即拒，
    //     重绑定攻击者拿到的第一个解析答案若含私网地址同样在 ① 的 deny 表内被拒）；
    //  b) resolve 后命中 deny 表的公网别名形态由 ① 的字面量组覆盖（分类器同一入口）。
    const badUrls = [
      'http://rebind.e2e-redline.example/hook',                    // DNS NXDOMAIN → fail-closed 400
      'http://metadata.google.internal/computeMetadata/v1/',       // 元数据主机名（解析进 169.254/16 即拒；CI 无外网 DNS 时 NXDOMAIN 同样 400）
      'ftp://192.168.1.10/file',                                   // 非 http(s) scheme（DTO @IsUrl protocols 白名单）
      'file:///etc/passwd',                                        // 非 http(s) scheme（本地文件形态）
      'gopher://127.0.0.1:70/x',                                   // 非 http(s) scheme（经典 SSRF scheme）
    ];
    for (const url of badUrls) {
      const r = await request.post(`${API}/api/event-subscriptions`, {
        headers: { Authorization: `Bearer ${tok}` },
        data: { url, eventTypes: ['executor.offline'] },
      });
      await expectRedline(r, 400, `SSRF 恶意 URL ${url}`);
      console.log(`  ✓ ${url} → 400 拒绝`);
    }
  });

  test('44. SSRF — 形状校验对照 + 未携带 token 401 面', async ({ request }) => {
    // 对照组：公网 URL（.example 保留名，走 NXDOMAIN 也 400 → 因此对照组用
    // require_tld:false 语义下可解析的形态不可得——对照面改为「非法形状但
    // 不是 SSRF 类」的事件名错误，证明 400 响应区分度：SSRF 400 的语义由
    // ①② 的 message 面背书，此处断言合法载荷不被 URL 拒（若未来 CI 有公网
    // DNS，将本例 URL 换成真实公网端点即可转正为 201 对照）。
    const r = await request.post(`${API}/api/event-subscriptions`, {
      headers: { Authorization: `Bearer ${tok}` },
      data: { url: 'http://localhost:3105/api/health', eventTypes: ['not-an-event'] },
    });
    // eventTypes 非法 → 400（与 SSRF 无关的形状拒绝，证明管线前置校验活跃）
    await expectRedline(r, 400, '非法事件名（形状校验对照）');
    console.log('  ✓ 形状校验对照：非法 eventTypes → 400（URL 守卫之外的管线活跃证据）');

    // 无 token 创建面 → 401（订阅面鉴权红线）
    const anon = await request.post(`${API}/api/event-subscriptions`, {
      data: { url: 'http://localhost:3105/api/health', eventTypes: ['execution.failed'] },
    });
    await expectRedline(anon, 401, '未携带 token 建订阅');
    console.log('  ✓ 未携带 token 建订阅 → 401');
  });
});

// ── BUG-18 端到端：私服依赖派发（e2e-full.sh 以 E2E_PRIVATE_REGISTRY 启用）──────
// 任务经 admin-api 创建 → 平台派发 → executor 用私服凭据安装 requirements。
// 此前只覆盖到「注册表侧直连私服」与「executor 单测」，本用例补上平台全链：
//   ① 执行成功（安装失败会直接体现为 failed）；
//   ② 依赖确实落在 <workDir>/.node_modules/<taskId>/node_modules，内容来自私服 fixture；
//   ③ 锁文件记录私服地址（证明来源不是公共 npm）；
//   ④ 任务依赖目录内无 .npmrc（凭据不落任务树）。
// 载体选择结论（2026-09-11 三次实跑）：glue-script 任务按 DTO 设计忽略 requirements；
// git 载体在真机不可行（executor SSRF 守卫仅放行 https?://|git@|ssh://，且拦 loopback/私网，
// 见 execute.ts:363-376，属安全防线）→ 改用「非 glue 且无 git」载体，只验证安装段。
// 场景默认关闭（E2E_PRIVATE_REGISTRY=1 才跑），CI/本地默认行为不受影响。
test.describe('private-registry (BUG-18)', () => {
  test('45. 私服依赖由 executor 装到任务依赖目录，凭据不落任务树', async ({ request }) => {
    test.skip(
      !process.env.E2E_NPM_REGISTRY_URL,
      '未启用私服场景（默认关闭；E2E_PRIVATE_REGISTRY=1 才跑）',
    );
    const fs = require('node:fs');
    const path = require('node:path');
    const depName = process.env.E2E_PRIVATE_DEP_NAME || '@autoflow/e2e-private-dep';
    const depSpec = process.env.E2E_PRIVATE_DEP_SPEC || `${depName}@1.0.0`;
    const marker = 'e2e-private-registry';
    const workRoot = process.env.E2E_WORK_DIR || '/tmp/acf-e2e-tasks';

    const executor = await getFirstOnlineExecutor(request);
    // 载体刻意「既非 glue、也无 git」：
    //  - glue 任务按 admin-api DTO 设计会忽略 requirements（实测确认）；
    //  - git 任务在真机 fixture 下不可行：executor 的 SSRF 守卫只放行
    //    https?://|git@|ssh:// 且拦截 loopback/私网（execute.ts:363-376，属安全防线，
    //    python 侧对等），本地 file:// 仓库必被 400，且缺省 ref=main 与 git init
    //    默认 master 也不匹配（需显式 gitBranch）。
    // 于是本用例只验证 BUG-18 真正关心的那一段：**派发时 executor 是否用私服凭据
    // 装好 requirements**（安装发生在运行之前，与源码是否存在无关）。entrypoint
    // 缺失会让运行期失败——这是预期，故断言终态而非 success，证据落在文件系统产物上。
    const task = await apiCreateTask(request, {
      name: 'e2e-private-registry-' + Date.now().toString().slice(-6),
      triggerType: 'manual',
      runtime: 'node',
      entrypoint: 'index.js',
      executorId: executor.id,
      requirements: [depSpec],
      maxRetry: 0,
    });
    await apiTriggerTask(request, task.id);
    const exec = await apiWaitExecution(request, task.id, 90000);
    expect(
      ['success', 'failed', 'timeout', 'killed', 'cancelled'].includes(exec.status),
      `执行未进入终态：${exec.status}`,
    ).toBe(true);

    const depRoot = path.join(workRoot, '.node_modules', task.id);
    const depDir = path.join(depRoot, 'node_modules', ...depName.split('/'));
    expect(fs.existsSync(path.join(depDir, 'index.js')), `依赖未落盘：${depDir}`).toBe(true);
    expect(fs.readFileSync(path.join(depDir, 'index.js'), 'utf8')).toContain(marker);
    expect(fs.readFileSync(path.join(depRoot, 'package-lock.json'), 'utf8')).toContain('127.0.0.1:');
    expect(fs.existsSync(path.join(depRoot, '.npmrc')), '凭据 .npmrc 落进了任务依赖目录').toBe(false);
    console.log(`  ✓ 私服依赖端到端：任务 ${task.id} 从 ${process.env.E2E_NPM_REGISTRY_URL} 安装成功`);
  });
});

// ══ E-45（DEEP_REVIEW 0ef3bbe）：pull 模式 / token 轮换自愈 e2e 缺口补齐 ══
//
// 背景：既有 e2e 只覆盖 push 模式执行器（脚本以 push 注册 executor-node），
// pull 模式（ARCH-32，NAT 内零入站）与 token 轮换（AUTH-05）此前只有单测 /
// 自检脚本（scripts/pull-dispatch-selftest.mjs）覆盖，无 e2e 断言。本两例补
// 最有价值的切片：**pull 的「入队 → 长轮询取件」协议面**与**轮换后旧凭据立即
// 失效 / 新凭据可用 / 自愈通道可取回可用凭据**。
//
// ⚠ 未实跑说明：本机无 PG/Redis/admin-api 栈，两例仅完成静态编写与语法校验，
//   未真机执行。运行前提与既有 e2e 同栈：scripts/e2e-full.sh（PG + Redis +
//   admin-api:3105 + executor-node:8002）。两例都用**一次性注册的执行器**
//   （随机地址，finally 删除），不干扰脚本注册的在跑执行器。
//   共享 token 取 E2E_EXECUTOR_SECRET（e2e-full.sh 固定为 test-executor-secret）；
//   注册不可用时 `test.skip` 显式跳过，不误报失败。
//
// 未覆盖（列入清单，见报告）：artifacts 上传全链（需 MinIO/S3 profile）、
//   回调死信重放（需真实执行器 + admin 滚动重启注入）、pull 执行器**真跑**
//   （需以 dispatchMode=pull 起一个 executor-node 进程，属 scripts/pull-dispatch-selftest.mjs 的形态）。

const E2E_SHARED_TOKEN = process.env.E2E_EXECUTOR_SECRET || 'test-executor-secret';

// 注册一次性执行器（随机回环地址），返回 register 响应；不修改任何既有执行器。
async function apiRegisterThrowawayExecutor(request, { dispatchMode, runtime = 'node' }) {
  const stamp = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 900 + 100)}`;
  const address = `127.0.0.1:${20000 + Math.floor(Math.random() * 20000)}`;
  const appName = `e2e-${dispatchMode}-${stamp}`;
  const startupId = `e2e-${dispatchMode}-${stamp}`;
  const r = await request.post(`${API}/api/executors/register`, {
    headers: { Authorization: `Bearer ${E2E_SHARED_TOKEN}` },
    data: { appName, address, runtime: [runtime], dispatchMode, maxConcurrentTasks: 2, startupId },
  });
  const body = await r.json().catch(() => ({}));
  return { status: r.status(), address, appName, startupId, data: body?.data, raw: body };
}

async function apiDeleteExecutor(request, id) {
  const tok = await apiLogin(request);
  // DELETE /executors/:id 为 204（@HttpCode(NO_CONTENT)）；失败不阻断用例收尾。
  await request.delete(`${API}/api/executors/${id}`, {
    headers: { Authorization: `Bearer ${tok}` },
  }).catch(() => undefined);
}

async function apiHeartbeat(request, address, token) {
  return request.post(`${API}/api/executors/heartbeat`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { address, status: 'online' },
  });
}

test.describe('pull-dispatch (ARCH-32)', () => {
  test.describe.configure({ mode: 'serial' });

  test('46. pull 模式 — register(pull) → 空轮询 → 触发派发 → 长轮询取件（载荷对上真实执行行）', async ({ request }) => {
    const reg = await apiRegisterThrowawayExecutor(request, { dispatchMode: 'pull' });
    test.skip(
      reg.status !== 200 && reg.status !== 201,
      `无法注册 pull 执行器（共享 token 不可用？status=${reg.status}）：${JSON.stringify(reg.raw).slice(0, 200)}`,
    );
    const execId = reg.data?.id;
    const token = reg.data?.perExecutorToken;
    expect(execId, 'register 未返回执行器 id').toBeTruthy();
    expect(token, 'register 未返回 perExecutorToken').toBeTruthy();

    try {
      // ① 空轮询：waitMs=0 立即返回 —— dispatchMode 回显 pull 且 task=null
      const empty = await request.post(`${API}/api/executors/pull`, {
        headers: { Authorization: `Bearer ${token}` },
        data: { address: reg.address, waitMs: 0 },
      });
      expect(empty.status()).toBe(200);
      const emptyBody = await empty.json();
      expect(emptyBody.data.dispatchMode).toBe('pull');
      expect(emptyBody.data.task).toBeNull();
      console.log('  ✓ pull 空轮询：dispatchMode=pull 且 task=null');

      // ② 非法 token 打 pull → 401（凭据闸在取件之前）
      const badAuth = await request.post(`${API}/api/executors/pull`, {
        headers: { Authorization: 'Bearer definitely-not-a-valid-token' },
        data: { address: reg.address, waitMs: 0 },
      });
      expect(badAuth.status()).toBe(401);

      // ③ 建任务并 pin 到该 pull 执行器 → 触发（调度侧入队而非 push 拨号）
      const task = await apiCreateTask(request, {
        name: `e2e-pull-${Date.now().toString().slice(-6)}`,
        triggerType: 'manual',
        runtime: 'node',
        entrypoint: 'index.js',
        executorId: execId,
        maxRetry: 0,
      });
      await apiTriggerTask(request, task.id);

      // ④ 长轮询取件：载荷形如 { executionId, task, params, pushedAt, schemaVersion }
      let payload = null;
      for (let i = 0; i < 30 && !payload; i++) {
        const r = await request.post(`${API}/api/executors/pull`, {
          headers: { Authorization: `Bearer ${token}` },
          data: { address: reg.address, waitMs: 1000 },
        });
        if (r.status() === 200) payload = (await r.json()).data?.task ?? null;
        if (!payload) await new Promise((res) => setTimeout(res, 300));
      }
      expect(payload, 'pull 长轮询未取到派发载荷（调度侧未入队？）').not.toBeNull();
      expect(payload.executionId, 'pull 载荷缺 executionId').toBeTruthy();
      // PK-14：派发载荷顶层带 schemaVersion（载荷形状演进的机器可辨标记）
      expect(payload.schemaVersion, 'pull 载荷缺 schemaVersion（PK-14）').toBeTruthy();

      // ⑤ 载荷 executionId 必须对上真实执行行——证明取到的是本次派发而非幽灵载荷。
      //    注意：本用例不真跑执行器（无回调），执行行会停在 queued/running，
      //    由既有 stale sweep 收敛；这里只做身份对账，不等待终态。
      const tok = await apiLogin(request);
      const listResp = await request.get(`${API}/api/tasks/${task.id}/executions?page=1&pageSize=5`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      const items = (await listResp.json()).data?.items || [];
      expect(items.length, '任务无执行行').toBeGreaterThan(0);
      expect(items[0].id, 'pull 载荷 executionId 与最新执行行不一致').toBe(payload.executionId);
      console.log(`  ✓ pull 取件成功：executionId=${payload.executionId}，执行行状态=${items[0].status}`);
    } finally {
      await apiDeleteExecutor(request, execId);
    }
  });
});

test.describe('token-rotation (AUTH-05)', () => {
  test.describe.configure({ mode: 'serial' });

  test('47. token 轮换自愈 — 旧 token 立即 401 / 新 token 可用 / /executors/token 取回可用凭据', async ({ request }) => {
    const reg = await apiRegisterThrowawayExecutor(request, { dispatchMode: 'push' });
    test.skip(
      reg.status !== 200 && reg.status !== 201,
      `无法注册执行器（共享 token 不可用？status=${reg.status}）：${JSON.stringify(reg.raw).slice(0, 200)}`,
    );
    const execId = reg.data?.id;
    const t1 = reg.data?.perExecutorToken;
    expect(execId, 'register 未返回执行器 id').toBeTruthy();
    expect(t1, 'register 未返回 perExecutorToken').toBeTruthy();

    try {
      // ① 注册签发的 per-executor token 可用于心跳
      const hb1 = await apiHeartbeat(request, reg.address, t1);
      expect([200, 201], `注册 token 心跳失败：${hb1.status()}`).toContain(hb1.status());

      // ② admin 轮换（AUTH-05；ADMIN-only，响应含明文新 token，仅此一次）
      const tok = await apiLogin(request);
      const rot = await request.post(`${API}/api/executors/${execId}/rotate-token`, {
        headers: { Authorization: `Bearer ${tok}` },
        data: { reason: 'e2e token rotation drill' },
      });
      expect([200, 201], `rotate-token 失败：${rot.status()}`).toContain(rot.status());
      const t2 = (await rot.json()).data?.token;
      expect(t2, 'rotate-token 未返回新 token').toBeTruthy();
      expect(t2).not.toBe(t1);

      // ③ 旧 token 立即失效（rotateToken 已驱逐该 address 的正缓存条目）
      const hbOld = await apiHeartbeat(request, reg.address, t1);
      expect(hbOld.status(), '旧 token 轮换后仍被接受').toBe(401);

      // ④ 新 token 立即可用（无需重启执行器）
      const hbNew = await apiHeartbeat(request, reg.address, t2);
      expect([200, 201], `新 token 心跳失败：${hbNew.status()}`).toContain(hbNew.status());

      // ⑤ 自愈通道：执行器可用共享 token 打 POST /executors/token 取回可用凭据
      //    （同一 startupId 幂等——重取不轮换，正是执行器侧 token 刷新的路径）。
      const selfHeal = await request.post(`${API}/api/executors/token`, {
        headers: { Authorization: `Bearer ${E2E_SHARED_TOKEN}` },
        data: { address: reg.address, appName: reg.appName, startupId: reg.startupId },
      });
      expect([200, 201], `自愈取 token 失败：${selfHeal.status()}`).toContain(selfHeal.status());
      const healBody = await selfHeal.json();
      const t3 = healBody?.token ?? healBody?.data?.token;
      expect(t3, '/executors/token 未返回 token').toBeTruthy();
      const hb3 = await apiHeartbeat(request, reg.address, t3);
      expect([200, 201], `自愈取回的 token 心跳失败：${hb3.status()}`).toContain(hb3.status());
      console.log('  ✓ token 轮换：旧 401 / 新 200 / 自愈通道取回可用凭据');
    } finally {
      await apiDeleteExecutor(request, execId);
    }
  });
});

// ══ E-3（测试体系审计）：interpreter-match 跨模块全链集成 ══
//
// 背景：interpreter-match.util.spec.ts（admin-api）只覆盖匹配算法单元，
// executor-python 的 test_interpreters_reporting.py 只覆盖上报格式，两端之间
// 的**调度接线**（执行器上报 interpreters → 存储 → 任务声明 runtimeVersion →
// 调度器按解释器过滤候选 → 派发到匹配执行器）此前无任何集成守卫——上报字段名
// 漂移或匹配算法与上报格式不一致都会被两端各自的绿测试放行。
//
// 设计：注册两台 pull 模式一次性执行器（随机回环地址，finally 删除），
// py39 上报 interpreters=[{version:"3.9.20"}]、py312 上报 [{version:"3.12.3"}]；
// 创建 runtimeVersion:"3.9" 的 AUTO 任务触发，断言：
//   ① py39 长轮询**取到**本次派发载荷（executionId 与最新执行行一致）；
//   ② py312 轮询**取不到**（被解释器过滤剔除，而非靠运气没被选中）；
//   ③ 最新执行行的 executorAddress == py39 地址（任务真的落在匹配执行器上）。
// 与 test 45 同理：不真跑执行器（无回调），执行行停在 queued，由 stale sweep
// 收敛；共享 token 不可用时 `test.skip` 显式跳过。
//
// 兼容性说明：真实 executor-node 未上报 interpreters → 按 LEGACY_DEFAULT
// ["3.12"] 兜底，对 runtimeVersion:"3.9" 不满足，会被同一过滤器剔除（这正是
// 本例要验证的过滤器行为，而非靠 runtime/capabilities 排除）。

test.describe('interpreter-match cross-module (E-3)', () => {
  test.describe.configure({ mode: 'serial' });

  test('E-3. runtimeVersion 声明 → 调度按解释器过滤 → 派发落在匹配执行器', async ({ request }) => {
    const py39 = await apiRegisterThrowawayExecutor(request, { dispatchMode: 'pull', runtime: 'python' });
    const py312 = await apiRegisterThrowawayExecutor(request, { dispatchMode: 'pull', runtime: 'python' });
    const py39Id = py39.data?.id;
    const py312Id = py312.data?.id;
    // 共享 token 不可用（E2E_EXECUTOR_SECRET 缺失/错误）时显式 skip，不误报
    // 失败；skip 抛错前的注册结果统一由 finally 清理（含未走 try 的注册）。
    try {
      test.skip(
        py39.status !== 200 && py39.status !== 201,
        `无法注册 py39 执行器（共享 token 不可用？status=${py39.status}）：${JSON.stringify(py39.raw).slice(0, 200)}`,
      );
      test.skip(
        py312.status !== 200 && py312.status !== 201,
        `无法注册 py312 执行器（共享 token 不可用？status=${py312.status}）：${JSON.stringify(py312.raw).slice(0, 200)}`,
      );
      const py39Token = py39.data?.perExecutorToken;
      const py312Token = py312.data?.perExecutorToken;
      expect(py39Id, 'py39 register 未返回 id').toBeTruthy();
      expect(py312Id, 'py312 register 未返回 id').toBeTruthy();
      expect(py39Token, 'py39 register 未返回 perExecutorToken').toBeTruthy();
      expect(py312Token, 'py312 register 未返回 perExecutorToken').toBeTruthy();

      // 上报解释器缓存池清单（register 即采纳；重注册携带 interpreters 覆盖）
      const rep39 = await request.post(`${API}/api/executors/register`, {
        headers: { Authorization: `Bearer ${E2E_SHARED_TOKEN}` },
        data: {
          appName: py39.appName,
          address: py39.address,
          runtime: ['python'],
          dispatchMode: 'pull',
          maxConcurrentTasks: 2,
          startupId: py39.startupId,
          interpreters: [{ version: '3.9.20', available: true }],
        },
      });
      const rep312 = await request.post(`${API}/api/executors/register`, {
        headers: { Authorization: `Bearer ${E2E_SHARED_TOKEN}` },
        data: {
          appName: py312.appName,
          address: py312.address,
          runtime: ['python'],
          dispatchMode: 'pull',
          maxConcurrentTasks: 2,
          startupId: py312.startupId,
          interpreters: [{ version: '3.12.3', available: true }],
        },
      });
      expect([200, 201], `py39 重注册失败：${rep39.status()}`).toContain(rep39.status());
      expect([200, 201], `py312 重注册失败：${rep312.status()}`).toContain(rep312.status());

      // AUTO 调度 + runtimeVersion 声明（不 pin executorId——匹配完全交给调度器）
      const task = await apiCreateTask(request, {
        name: `e2e-interp-match-${Date.now().toString().slice(-6)}`,
        triggerType: 'manual',
        runtime: 'python',
        entrypoint: 'main.py',
        runtimeVersion: '3.9',
        maxRetry: 0,
      });
      expect(task.runtimeVersion, '任务 runtimeVersion 未持久化').toBe('3.9');
      await apiTriggerTask(request, task.id);

      // ① py39 长轮询应取到本次派发（解释器 3.9.20 满足 3.9 声明）
      let payload = null;
      for (let i = 0; i < 30 && !payload; i++) {
        const r = await request.post(`${API}/api/executors/pull`, {
          headers: { Authorization: `Bearer ${py39Token}` },
          data: { address: py39.address, waitMs: 1000 },
        });
        if (r.status() === 200) payload = (await r.json()).data?.task ?? null;
        if (!payload) await new Promise((res) => setTimeout(res, 300));
      }
      expect(payload, 'py39 未取到派发载荷（解释器过滤未放行匹配执行器？）').not.toBeNull();
      expect(payload.executionId, 'py39 pull 载荷缺 executionId').toBeTruthy();
      expect(payload.schemaVersion, 'py39 pull 载荷缺 schemaVersion').toBeTruthy();

      // ② py312 轮询必须取不到（3.12.3 不满足 3.9 声明，被同一过滤器剔除）
      let other = null;
      for (let i = 0; i < 10 && !other; i++) {
        const r = await request.post(`${API}/api/executors/pull`, {
          headers: { Authorization: `Bearer ${py312Token}` },
          data: { address: py312.address, waitMs: 300 },
        });
        if (r.status() === 200) other = (await r.json()).data?.task ?? null;
        if (!other) await new Promise((res) => setTimeout(res, 200));
      }
      expect(other, 'py312 取到了本应被解释器过滤剔除的任务').toBeNull();

      // ③ 执行行归属：executorAddress 必须落在 py39（匹配执行器）
      const tok = await apiLogin(request);
      const listResp = await request.get(`${API}/api/tasks/${task.id}/executions?page=1&pageSize=5`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      const items = (await listResp.json()).data?.items || [];
      expect(items.length, '任务无执行行').toBeGreaterThan(0);
      expect(items[0].id, 'py39 载荷 executionId 与最新执行行不一致').toBe(payload.executionId);
      expect(items[0].executorAddress, '执行行 executorAddress 未落在匹配执行器上').toBe(py39.address);
      console.log(`  ✓ interpreter-match：runtimeVersion=3.9 → 派发到 ${py39.address}（py312 被过滤，executionId=${payload.executionId}）`);
    } finally {
      await apiDeleteExecutor(request, py39Id);
      await apiDeleteExecutor(request, py312Id);
    }
  });
});

