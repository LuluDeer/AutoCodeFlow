/**
 * 新工作台 IA 真机 DOM 验收：首屏一句话启动 / quick card 填词 / 会话态对话流 /
 * 执行过程折叠 / 审批唯一主卡 / Inspector 抽屉 / 窄屏断点 / 深浅色 / 键盘路径。
 *
 * 运行：cd apps/executor-desktop && npm run build:main && npm run build:renderer &&
 *   npx playwright test --config=e2e/playwright.config.js e2e/workbench-ux.spec.js --workers=1
 */
const { test, expect, _electron: electron } = require('@playwright/test');
const path = require('path');
const os = require('os');
const fs = require('fs');

const APP_ENTRY = path.join(__dirname, '..', 'dist', 'main', 'index.js');
const ELECTRON_BIN = require('electron');
const SHOT_DIR = path.join(__dirname, '..', 'test-results', 'new-ia');

const NOW = '2026-11-30T00:00:00.000Z';
const PROVIDER = {
  id: 'qa-provider', label: 'QA Provider', model: 'qa-model',
  baseUrlMasked: 'http://stub.local/v1', apiKeyMasked: true, apiKeyPlaintext: false, enabled: true,
};
const SESSION = {
  id: 'qa-ia-session', title: '一句话启动', goal: '帮我梳理今天的风险', workspaceRoot: '/tmp/qa-ia-ws',
  status: 'waiting_approval', createdAt: NOW, updatedAt: NOW, model: 'qa-model',
  steps: [
    { seq: 1, kind: 'user', summary: '帮我梳理今天的风险', timestamp: NOW },
    { seq: 2, kind: 'assistant', summary: '已整理出三项风险', timestamp: NOW },
    { seq: 3, kind: 'tool', summary: '读取工作区', timestamp: NOW, toolPart: { tool: 'local.read', status: 'ok' } },
  ],
  approvals: [{ key: 'apr-qa-1', title: '执行本地脚本', detail: '将写入 report.md', tool: 'local.trialRun', status: 'pending', createdAt: NOW }],
};

function writeFixtureStub(mode) {
  const file = path.join(os.tmpdir(), `acf-new-ia-${mode}-${process.pid}-${Date.now()}.js`);
  const list = mode === 'session' ? [SESSION] : [];
  const delay = mode === 'loading' ? 8000 : 0;
  fs.writeFileSync(file, [
    "const electron = require('electron');",
    'const fs = require("fs");',
    'const orig = electron.ipcMain.handle.bind(electron.ipcMain);',
    `const SESSION = ${JSON.stringify(SESSION)};`,
    `const PROVIDER = ${JSON.stringify(PROVIDER)};`,
    'electron.ipcMain.handle = (channel, listener) => {',
    '  if (channel === "localAgent:listSessions" || channel === "localAgent:listSessionsWithDeleted") {',
    '    return orig(channel, async () => {',
    `      await new Promise((r) => setTimeout(r, ${delay}));`,
    `      return { ok: true, data: ${JSON.stringify(list)} };`,
    '    });',
    '  }',
    '  if (channel === "localAgent:getSession") return orig(channel, async () => ({ ok: true, data: SESSION }));',
    '  if (channel === "localAgent:getProviders") return orig(channel, async () => ({ ok: true, data: [PROVIDER] }));',
    '  if (channel === "config:get") return orig(channel, async () => ({ ok: true, data: { agentPermissionProfile: "standard", agentCodeExecution: "sandbox" } }));',
    '  if (channel === "localAgent:readRecentWorkspaces") return orig(channel, async () => ({ ok: true, data: ["/tmp/qa-ia-ws"] }));',
    '  if (channel === "localAgent:createSession") return orig(channel, async () => ({ ok: true, data: SESSION }));',
    '  if (channel === "localAgent:decideApproval") return orig(channel, async () => ({ ok: true, data: SESSION }));',
    '  if (channel === "localAgent:getConnectionStatus") return orig(channel, async () => ({ ok: true, data: { state: "connected", reason: "ok", message: "中台连接正常", checkedAt: "", baseUrlMasked: "http://stub.local", version: "2.1.0" } }));',
    '  return orig(channel, listener);',
    '};',
    `require(${JSON.stringify(APP_ENTRY)});`,
  ].join('\n'));
  return file;
}

async function waitForMainPage(app, timeoutMs = 30000) {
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

async function openWorkbench(app, size = { width: 1440, height: 900 }) {
  const first = await app.firstWindow();
  await first.waitForLoadState('domcontentloaded');
  const skip = first.locator('[data-testid="wizard-skip-local"]');
  if (await skip.count()) await skip.click();
  const win = await waitForMainPage(app);
  await app.evaluate(({ BrowserWindow }, s) => {
    BrowserWindow.getAllWindows()[0]?.setSize(s.width, s.height);
  }, size);
  await win.locator('#workbench-tab').click();
  return { win, panel: win.locator('#workbench-panel') };
}

async function launchWith(mode, size) {
  const stub = writeFixtureStub(mode);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), `acf-new-ia-${mode}-`));
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const app = await electron.launch({
    executablePath: ELECTRON_BIN,
    args: ['--no-sandbox', '--ozone-platform=headless', '--lang=zh-CN', stub],
    env: { ...process.env, LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8', ELECTRON_USER_DATA_DIR: userData },
  });
  const opened = await openWorkbench(app, size);
  return {
    ...opened, app,
    async close() {
      await app.close();
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(stub, { force: true });
    },
  };
}

test.describe('新工作台 IA 真机 DOM 验收', () => {
  test.setTimeout(180_000);

  test('首屏一句话启动：hero + 大输入 + 五张起步卡，quick card 真填词', async () => {
    const ctx = await launchWith('empty');
    try {
      const { panel, win } = ctx;
      await expect(panel.locator('[data-testid="wb-start-input"]')).toBeVisible({ timeout: 15_000 });
      await expect(panel.locator('[data-testid="wb-start-submit"]')).toBeDisabled();
      await expect(panel.locator('[data-testid="wb-quick-start-plan"]')).toBeVisible();
      await expect(panel.locator('[data-testid^="wb-quick-start-"]')).toHaveCount(5);
      await expect(panel.locator('[data-testid="wb-connection-status"]')).toBeVisible();
      await expect(panel.locator('.wb-more-options')).toBeVisible();
      await win.screenshot({ path: path.join(SHOT_DIR, 'first-screen-1440x900.png') });

      await panel.locator('[data-testid="wb-quick-start-risk"]').click();
      await expect(panel.locator('[data-testid="wb-start-input"]')).not.toHaveValue('');
      await expect(panel.locator('[data-testid="wb-start-submit"]')).toBeEnabled();
      await win.screenshot({ path: path.join(SHOT_DIR, 'quick-card-filled-1440x900.png') });
    } finally {
      await ctx.close();
    }
  });

  test('会话态：对话流 + 唯一审批主卡 + 执行过程默认折叠/可展开 + Inspector 抽屉', async () => {
    const ctx = await launchWith('session');
    try {
      const { panel, win } = ctx;
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15_000 });
      await expect(panel.locator('[data-testid="wb-conversation"]')).toBeVisible();
      await expect(panel.locator('[data-testid="timeline-approvals"] .wb-approval-card.is-pending')).toHaveCount(1);
      await expect(panel.locator('[data-testid="timeline-approvals"] button.btn-primary')).toHaveCount(1);
      await expect(panel.locator('[data-testid="wb-inspector"]')).toHaveCount(0);

      const details = panel.locator('[data-testid="wb-execution-details"]');
      await expect(details).not.toHaveAttribute('open', '');
      await details.locator('summary.wb-execution-toggle').click();
      await expect(details).toHaveAttribute('open', '');
      await expect(details.locator('.wb-execution-step').first()).toBeVisible();
      await win.screenshot({ path: path.join(SHOT_DIR, 'conversation-expanded-1440x900.png') });

      await panel.locator('[data-testid="wb-inspector-toggle"]').click();
      const inspector = panel.locator('[data-testid="wb-inspector"]');
      await expect(inspector).toBeVisible();
      await expect(inspector).toHaveAttribute('role', 'dialog');
      await expect(inspector).toHaveAttribute('aria-modal', 'true');
      await expect(inspector.locator('[data-testid="inspector-approvals-summary"]')).toBeVisible();
      await expect(inspector.locator('[data-testid="inspector-export-markdown"]')).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test('窄屏断点：820 rail 抽屉焦点闭环；375 首屏输入仍可达', async () => {
    const ctx = await launchWith('empty', { width: 820, height: 900 });
    try {
      const { panel, win, app } = ctx;
      const railBtn = panel.locator('.wb-head button[aria-controls="localwb-session-rail"]');
      await expect(railBtn).toBeVisible({ timeout: 15_000 });
      await railBtn.click();
      const rail = panel.locator('[data-testid="wb-rail"]');
      await expect(rail).toHaveAttribute('role', 'dialog');
      await expect(rail).toHaveAttribute('aria-modal', 'true');
      await win.keyboard.press('Escape');
      await expect(rail).not.toHaveAttribute('role', 'dialog');
      await win.screenshot({ path: path.join(SHOT_DIR, 'first-screen-820x900.png') });

      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(375, 812));
      await win.waitForTimeout(300);
      await expect(panel.locator('[data-testid="wb-start-input"]')).toBeVisible();
      await win.screenshot({ path: path.join(SHOT_DIR, 'first-screen-375x812.png') });
    } finally {
      await ctx.close();
    }
  });

  test('深浅色：data-theme 切换后主区计算色真实变化', async () => {
    const ctx = await launchWith('empty');
    try {
      const { panel, win } = ctx;
      await expect(panel.locator('[data-testid="wb-start-input"]')).toBeVisible({ timeout: 15_000 });
      const light = await win.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
      await win.evaluate(() => {
        document.documentElement.setAttribute('data-theme', 'dark');
        document.documentElement.style.colorScheme = 'dark';
      });
      await win.waitForTimeout(200);
      const dark = await win.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
      expect(dark, `浅色=${light} 深色=${dark}`).not.toBe(light);
      await win.screenshot({ path: path.join(SHOT_DIR, 'dark-1440x900.png') });
    } finally {
      await ctx.close();
    }
  });

  test('键盘路径：Ctrl+Enter 从一句话启动进入会话态', async () => {
    const ctx = await launchWith('empty');
    try {
      const { panel } = ctx;
      const input = panel.locator('[data-testid="wb-start-input"]');
      await expect(input).toBeVisible({ timeout: 15_000 });
      await input.fill('帮我梳理今天的风险');
      await input.press('Control+Enter');
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15_000 });
    } finally {
      await ctx.close();
    }
  });
});
