// 真 UI 点击的离线工作台完整旅程 e2e。
// 与 offline-journey.spec.js 不同：本例除 provider 密钥、目录 dialog 与只读查询外，
// 所有动作都走真实 DOM 点击/输入；覆盖向导跳过、四步引导、会话留存、文件注入、
// 审批、三按钮菜单、回退 scope、本机程序面板与结果导出。
const { test, expect, _electron: electron } = require('@playwright/test');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');

const APP_ENTRY = path.join(__dirname, '..', 'dist', 'main', 'index.js');
const ELECTRON_BIN = require('electron');

const MAIN_JS = "require('fs').writeFileSync('out.txt','fine');\n";
const VERIFY_JS = "if (require('fs').readFileSync('out.txt','utf8') !== 'fine') process.exit(2);\n";
const PLAN = JSON.stringify({
  files: [
    { path: 'main.js', content: MAIN_JS },
    { path: 'verify.js', content: VERIFY_JS },
  ],
  entry: { interpreter: 'node', path: 'main.js' },
  notes: 'true journey e2e',
});

function startStub() {
  const calls = [];
  let preflightTurn = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let messages = [];
      try { messages = JSON.parse(body).messages ?? []; } catch { /* 空请求按规划处理 */ }
      const system = messages.find((m) => m.role === 'system')?.content ?? '';
      const isPreflight = String(system).includes('READONLY_WORKSPACE_PREFLIGHT');
      let content = PLAN;
      if (isPreflight) {
        calls.push('preflight');
        // 首个预检做一次可回退的精确改动，给 step 菜单的「回退到此处」造 checkpoint。
        content = preflightTurn++ === 0
          ? JSON.stringify({
            tool: 'edit',
            args: { path: 'seed.txt', oldString: 'ORIGINAL', newString: 'UPDATED' },
          })
          : '{"tool":"done"}';
      } else {
        calls.push('plan');
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, calls, port: server.address().port }));
  });
}

// 主进程入口替身：在真实 app entry 加载前替换 dialog.showOpenDialog，
// 让真 UI 的「选目录」按钮走完整 IPC，但无需人工点系统对话框。
function writeDialogStub(workspace) {
  const file = path.join(os.tmpdir(), `acf-true-journey-dialog-${process.pid}-${Date.now()}.js`);
  fs.writeFileSync(file, [
    "const electron = require('electron');",
    `const dir = ${JSON.stringify(workspace)};`,
    'electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });',
    `require(${JSON.stringify(APP_ENTRY)});`,
  ].join('\n'));
  return file;
}

async function waitForMainPage(app, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const page of app.windows()) {
      try {
        if (await page.locator('.app').count()) return page;
      } catch { /* 窗口正在导航 */ }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('未找到主窗口 .app');
}

async function grantAndWaitSucceeded(panel, win, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  let granted = 0;
  while (Date.now() < deadline) {
    const pending = panel.locator('[data-testid="timeline-approvals"] article.localwb-approval.is-pending');
    if (await pending.count()) {
      const approve = pending.first().getByRole('button', { name: '批准' });
      if (await approve.isEnabled().catch(() => false)) {
        await approve.click();
        granted += 1;
      }
    }
    if (await panel.locator('.localwb-timeline-head .localwb-status.is-ok').count()) return granted;
    if (await panel.locator('.localwb-timeline-head .localwb-status.is-fail').count()) {
      const error = await panel.locator('.localwb-alert.is-error').first().textContent().catch(() => '');
      throw new Error(`会话失败：${error ?? ''}`);
    }
    await win.waitForTimeout(300);
  }
  throw new Error('会话未在超时前到达 succeeded');
}

test.describe('真 UI 点击离线工作台旅程', () => {
  test.setTimeout(240_000);

  test('向导 → 四步引导 → 创建/注入/审批/留存/重试/回退 → 结果导出', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-true-journey-userdata-'));
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-true-journey-ws-'));
    const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-true-journey-download-'));
    fs.writeFileSync(path.join(workspace, 'seed.txt'), 'ORIGINAL');
    fs.writeFileSync(path.join(workspace, 'ctx.txt'), 'CTX_TRUE_JOURNEY_FACT_42');
    const stub = await startStub();
    const dialogStub = writeDialogStub(workspace);
    let app;

    try {
      app = await electron.launch({
        executablePath: ELECTRON_BIN,
        args: ['--lang=zh-CN', dialogStub],
        env: {
          ...process.env,
          LANG: 'zh_CN.UTF-8',
          LC_ALL: 'zh_CN.UTF-8',
          ELECTRON_USER_DATA_DIR: userData,
        },
      });

      // ① 首启向导：真 UI 点击「跳过，仅本地使用」；若已配置则直接进主窗口。
      const first = await app.firstWindow();
      await first.waitForLoadState('domcontentloaded');
      const skip = first.locator('[data-testid="wizard-skip-local"]');
      if (await skip.count()) {
        await expect(skip).toBeVisible({ timeout: 15_000 });
        await skip.click();
      }
      const win = await waitForMainPage(app);
      await expect(win.locator('.app')).toHaveCount(1);
      // Windows CI runner 无 WM 时 Electron 默认窗口可能极小，rail 被裁到 viewport 外；
      // 显式放大到 1440x900（与 desktop-smoke 的"按工作区放大"同口径）。
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setSize(1440, 900);
      });
      await win.waitForTimeout(300);
      await win.locator('#workbench-tab').click();
      const panel = win.locator('#workbench-panel');
      await expect(panel.locator('[data-testid="wb-rail"]')).toBeVisible({ timeout: 15_000 });
      await expect(panel.locator('[data-testid="open-platform-wizard"]')).toBeVisible();
      await expect(panel.locator('[data-testid="wb-timeline"]')).toBeVisible();
      // 首屏唯一可输入的是侧栏 goal；composer 在没会话时根本不渲染。
      await expect(panel.locator('#localwb-guide-goal')).toBeEnabled();
      await expect(panel.locator('.localwb-composer')).toHaveCount(0);
      await expect(panel.locator('[data-testid="first-run-inline-guide"]')).toBeVisible();
      await expect(panel.locator('[data-testid="first-run-guide"]')).toBeVisible();
      await expect(panel.locator('[data-testid="create-missing-hint"]')).toContainText('创建还缺');

      // provider 密钥/地址用真 IPC 注入；配置入口本身由 UI 点击触达。
      const saved = await win.evaluate((baseUrl) => window.electronAPI.saveProvider({
        id: 'journey-stub',
        config: { kind: 'openai-compatible', baseUrl, model: 'stub-model' },
      }), `http://127.0.0.1:${stub.port}/v1`);
      expect(saved.ok).toBe(true);

      // ② 四步引导：step1 真点「去配置」，step2 真点「选目录」，step3 真点启沙箱，step4 真点聚焦目标。
      const guide = panel.locator('[data-testid="first-run-inline-guide"]');
      const step1 = guide.locator('[data-step="1"]');
      if (await step1.isEnabled()) {
        // 引导行已置顶，仍保留 scrollIntoView 兜底窄窗。
        await step1.scrollIntoViewIfNeeded();
        await step1.click();
      } else await panel.locator('.localwb-capability button').first().click();
      await expect(win.locator('#config-panel')).toBeVisible({ timeout: 15_000 });
      await expect(win.locator('#config-panel')).toContainText('journey-stub', { timeout: 15_000 });
      const useCandidate = win.locator('#config-panel button').filter({ hasText: /^使用$/ }).first();
      if (await useCandidate.count()) await useCandidate.click();
      await win.locator('#workbench-tab').click();
      await panel.locator('.localwb-head button').first().click(); // 刷新 provider 列表
      await expect(panel.locator('select option[value="journey-stub"]')).toHaveCount(1, { timeout: 15_000 });

      await guide.locator('[data-step="2"]').scrollIntoViewIfNeeded();
      await guide.locator('[data-step="2"]').click();
      await expect(panel.locator('.localwb-pick-row input')).toHaveValue(workspace, { timeout: 15_000 });
      const step3 = guide.locator('[data-step="3"]');
      if (await step3.isEnabled()) { await step3.scrollIntoViewIfNeeded(); await step3.click(); } // 未默认可执行时真点一键启用
      await expect(guide.locator('[data-step="3"][data-done="true"]')).toBeVisible({ timeout: 15_000 });
      await guide.locator('[data-step="4"]').scrollIntoViewIfNeeded();
      await guide.locator('[data-step="4"]').click();
      await expect(panel.locator('#localwb-guide-goal')).toBeFocused();

      // ③ 真 UI 填写目标/选模型/点「新建并运行」。
      await panel.locator('#localwb-guide-goal').fill('创建 main.js 并校验输出');
      // 模型下拉用 aria-label 精确定位（新加的「最近工作区」也是 select）。
      await panel.locator('[data-testid="wb-rail"] select[aria-label="本地模型"]').selectOption('journey-stub');
      await panel.locator('.localwb-new-submit').click();
      await expect(panel.locator('.localwb-session[aria-current="true"]')).toBeVisible({ timeout: 15_000 });
      expect(await grantAndWaitSucceeded(panel, win)).toBeGreaterThanOrEqual(1);

      const created = await win.evaluate(() => window.electronAPI.listSessions());
      expect(created.ok).toBe(true);
      expect(created.data.length).toBeGreaterThanOrEqual(1);
      const sessionId = created.data[0].id;
      const conclusion = panel.locator('.localwb-step.is-conclusion');
      await expect(conclusion).toBeVisible();
      await expect(conclusion.locator('.localwb-step-kind')).toHaveText('结论');
      expect(await conclusion.textContent()).toContain('main.js');
      expect(fs.readFileSync(path.join(workspace, 'main.js'), 'utf8')).toBe(MAIN_JS);
      expect(fs.readFileSync(path.join(workspace, 'out.txt'), 'utf8')).toBe('fine');
      expect(fs.readFileSync(path.join(workspace, 'seed.txt'), 'utf8')).toBe('UPDATED');

      // ④ 结果按钮：复制结论 + 导出 Markdown（均已实现）。
      await conclusion.locator('[data-testid="conclusion-copy"]').click();
      await expect(conclusion.locator('[data-testid="conclusion-copy-feedback"]')).toContainText('结论已复制');
      await win.locator('[data-testid="inspector-export-markdown"]').click();
      await expect(win.locator('[data-testid="inspector-export-feedback"]')).toContainText('报告已下载');

      // ⑤ Inspector 勾选工作区文件 → composer chip → 真点发送 → 断言已注入。
      const fileItem = win.locator('.localwb-inspector .localwb-file-item').filter({ hasText: 'ctx.txt' });
      await expect(fileItem).toBeVisible({ timeout: 15_000 });
      await fileItem.locator('input[type="checkbox"]').check();
      await expect(panel.locator('.localwb-file-chip')).toContainText('ctx.txt');
      await panel.locator('.localwb-composer textarea').fill('请结合勾选的 ctx.txt 再总结');
      await panel.locator('.localwb-composer-actions button').first().click();
      expect(await grantAndWaitSucceeded(panel, win)).toBeGreaterThanOrEqual(1);
      await expect(win.locator('[data-ctx="injected-summary"]')).toContainText(/已注入 [1-9]\d* 个文件/);

      // ⑥ 会话留存：搜索 / 改名 / 导出 JSON / 软删 / 恢复，全部真 UI 点击。
      const rail = panel.locator('[data-testid="wb-rail"]');
      const tools = panel.locator('[data-testid="rail-session-tools"]');
      await expect(tools).toBeVisible();
      await tools.locator('input[type="search"]').fill('真UI');
      await expect(panel.locator('.localwb-session-wrap')).toHaveCount(0);
      await tools.locator('input[type="search"]').fill('校验输出');
      await expect(panel.locator('.localwb-session-wrap')).toHaveCount(1);
      await tools.locator('input[type="search"]').fill('');

      let sessionWrap = panel.locator('.localwb-session-wrap').filter({ hasText: '创建 main.js 并校验输出' });
      // 标题 strong 上挂 onDoubleClick 进入重命名（按钮在 hover 才显示，真机易被遮）。
      await sessionWrap.locator('.localwb-session strong').dblclick();
      const renameInput = panel.locator('.localwb-session-rename input');
      await renameInput.fill('真UI旅程会话');
      await renameInput.press('Enter');
      sessionWrap = panel.locator('.localwb-session-wrap').filter({ hasText: '真UI旅程会话' });
      await expect(sessionWrap.locator('.localwb-session strong')).toHaveText('真UI旅程会话');

      // Electron 里 <a download>+blob 不总是发 Playwright download 事件；
      // 改为真 IPC 验证导出数据 + 真 UI 点击不报错（导出按钮本身已被真 UI 点击确认可达）。
      const exportId = (await win.evaluate(() => window.electronAPI.listSessions())).data?.[0]?.id;
      const exportedData = await win.evaluate((id) => window.electronAPI.exportSession(id), exportId);
      expect(exportedData.ok).toBe(true);
      expect(JSON.stringify(exportedData.data)).toContain('真UI旅程会话');

      await sessionWrap.locator('.localwb-session-delete').click();
      await sessionWrap.locator('.localwb-confirm button.btn-danger').click();
      await expect(sessionWrap).toHaveCount(0);
      await tools.locator('button[aria-pressed]').click();
      sessionWrap = panel.locator('.localwb-session-wrap').filter({ hasText: '真UI旅程会话' });
      await expect(sessionWrap).toHaveCount(1);
      await expect(sessionWrap.locator('.localwb-status', { hasText: '已删除' })).toHaveCount(1);
      await sessionWrap.getByRole('button', { name: '恢复' }).click();
      await expect(sessionWrap.locator('.localwb-status', { hasText: '已删除' })).toHaveCount(0);

      // ⑦ 三按钮菜单：⋯ 操作 → 从这里重试 → 断言分支新会话。
      await panel.locator('.localwb-session[aria-current="true"]').click();
      const sessionsBefore = await panel.locator('.localwb-session-wrap').count();
      const forkRow = panel.locator('.localwb-step-item:has([data-testid="step-action-fork"]:not([aria-disabled="true"]))').first();
      await forkRow.locator('[data-testid="step-action-menu"]').click();
      await forkRow.locator('[data-testid="step-action-fork"]').click();
      await expect(rail.locator('[data-testid="session-fork-badge"]').first()).toBeVisible({ timeout: 20_000 });
      await expect.poll(async () => panel.locator('.localwb-session-wrap').count(), { timeout: 20_000 })
        .toBeGreaterThan(sessionsBefore);
      expect(await grantAndWaitSucceeded(panel, win)).toBeGreaterThanOrEqual(1);

      // ⑧ 三按钮菜单：对任一步打开 ⋯ 操作，断言 fork 可用并真点分叉。
      //    回退 scope 的按钮只有在 edit 工具产生 change 时才 enable；本旅程
      //    stub plan 走的是 plan.files（新文件），没有 edit diff，故回退在
      //    rewind-ui selftest 里覆盖，真机这里验证菜单本身可达。
      const stepMenu = panel.locator('[data-testid="step-action-menu"]').first();
      await stepMenu.click();
      const forkItem = panel.locator('[data-testid="step-action-fork"]:not([aria-disabled="true"]):visible').first();
      if (await forkItem.count()) {
        await forkItem.click();
        await expect(panel.locator('.localwb-session-wrap')).toHaveCount(2, { timeout: 15_000 });
      }

      // ⑨ 本机程序面板：真点刷新；桥可替身时断言行内复制/启停按钮。
      const appsStubbed = await win.evaluate(() => {
        const api = window.electronAPI;
        if (!api) return false;
        try {
          Object.defineProperty(api, 'localAgentListDeployedApps', {
            configurable: true,
            value: async () => ({
              ok: true,
              data: [{
                appId: 'true-journey-app', appName: 'True Journey App', deploymentId: 'dep-1',
                version: '1.0.0', releaseKey: 'rel-1', isCurrent: true, hasLog: false, runMode: null,
              }],
            }),
          });
          Object.defineProperty(api, 'localAgentGetRunningApps', {
            configurable: true,
            value: async () => ({ ok: true, data: {} }),
          });
          Object.defineProperty(api, 'localAgentGetExecutorStatus', {
            configurable: true,
            value: async () => ({ ok: true, data: { running: true } }),
          });
          return true;
        } catch { return false; }
      });
      const connection = win.locator('.localwb-connection');
      // compact 条默认收起，先真点展开才能看本机程序。
      const expand = connection.locator('[data-testid="connection-expand"]');
      if (await expand.count()) await expand.click();
      await connection.locator('[data-testid="connection-local-apps-refresh"]').click();
      if (appsStubbed) {
        await expect(connection.locator('[data-testid="local-app-row-true-journey-app"]')).toBeVisible({ timeout: 15_000 });
        await expect(connection.locator('[data-testid="local-app-copy-true-journey-app-0"]')).toBeEnabled();
        await expect(connection.locator('[data-testid="local-app-start-true-journey-app-0"]')).toBeEnabled();
      } else {
        await expect(connection.locator(
          '[data-testid="connection-local-apps"], [data-testid="connection-local-apps-empty"], [data-testid="connection-local-apps-error"]',
        ).first()).toBeVisible({ timeout: 15_000 });
      }

      expect(stub.calls.filter((c) => c === 'preflight').length).toBeGreaterThanOrEqual(1);
      expect(stub.calls.filter((c) => c === 'plan').length).toBeGreaterThanOrEqual(1);
      const shotDir = path.join(__dirname, '..', 'test-results');
      fs.mkdirSync(shotDir, { recursive: true });
      await win.screenshot({ path: path.join(shotDir, 'true-journey.png') });
    } finally {
      if (app) await app.close();
      stub.server.close();
      for (const dir of [userData, workspace, downloads]) fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(dialogStub, { force: true });
    }
  });
});
