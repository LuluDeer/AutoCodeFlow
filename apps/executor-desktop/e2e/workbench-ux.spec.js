/**
 * 新工作台 IA 真机 DOM 验收：首屏一句话启动 / quick card 填词 / 会话态对话流 /
 * 执行过程折叠 / 审批唯一主卡 / Inspector 抽屉 / 窄屏断点 / 深浅色 / 键盘路径。
 *
 * 运行：cd apps/executor-desktop && npm run build:main && npm run build:renderer &&
 *   npx playwright test --config=e2e/playwright.config.js e2e/workbench-ux.spec.js --workers=1
 */
require('./electron-win-cleanup').installWinCleanupHooks();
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
  approvals: [{ key: 'apr-qa-1', title: '执行本地脚本', detail: '将写入 report.md', tool: 'local.trialRun', status: 'pending', createdAt: NOW, optionIds: ['grant_once', 'grant_session', 'grant_workspace', 'deny'] }],
};

function writeFixtureStub(mode, overrides = {}, failOnce = {}, extraSessions = []) {
  const file = path.join(os.tmpdir(), `acf-new-ia-${mode}-${process.pid}-${Date.now()}.js`);
  const session = { ...SESSION, ...overrides };
  const list = mode === 'session' ? [session, ...extraSessions] : [];
  const delay = mode === 'loading' ? 8000 : 0;
  const firstRun = mode === 'firstrun';
  // CR10-04（R375）：产品 locale 现在按「显式设置 > 系统语言」判定。e2e 的
  // `--lang=zh-CN` 在 Playwright/headless Electron 下不一定反映到 navigator.language，
  // 夹具必须像真实用户配置一样显式钉住中文，否则中文文案断言会随宿主语言漂移。
  const initialConfig = mode === 'minimal'
    ? { agentPermissionProfile: 'minimal', agentCodeExecution: '', uiLanguage: 'zh' }
    : { agentPermissionProfile: 'standard', agentCodeExecution: 'sandbox', uiLanguage: 'zh' };
  // FV-04/FV-07：首启深链的自动探测固定返回 1 个 chat + 3 个 embedding，避免依赖本机 LM Studio。
  const probeCandidates = [
    { id: 'stub-chat', baseUrl: 'http://stub.local/v1', model: 'stub-model', source: 'lm-studio' },
    { id: 'stub-emb-1', baseUrl: 'http://stub.local/v1', model: 'text-embedding-3-small', source: 'lm-studio' },
    { id: 'stub-emb-2', baseUrl: 'http://stub.local/v1', model: 'text-embedding-3-large', source: 'lm-studio' },
    { id: 'stub-emb-3', baseUrl: 'http://stub.local/v1', model: 'nomic-embed-text-v1.5', source: 'lm-studio' },
  ];
  fs.writeFileSync(file, [
    "const electron = require('electron');",
    'const fs = require("fs");',
    'const orig = electron.ipcMain.handle.bind(electron.ipcMain);',
    `const SESSION = ${JSON.stringify(session)};`,
    `const ALL_SESSIONS = ${JSON.stringify(list)};`,
    `const PROVIDER = ${JSON.stringify(PROVIDER)};`,
    `const FIRST_RUN = ${JSON.stringify(firstRun)};`,
    `const PROBE_CANDIDATES = ${JSON.stringify(probeCandidates)};`,
    `let CONFIG = ${JSON.stringify(initialConfig)};`,
    'let SAVED_PROVIDERS = [];',
    `const FAIL_ONCE = ${JSON.stringify(failOnce)};`,
    'const FAILED = new Set();',
    'const failOnce = (channel) => {',
    '  if (Object.prototype.hasOwnProperty.call(FAIL_ONCE, channel) && !FAILED.has(channel)) {',
    '    FAILED.add(channel);',
    '    return { ok: false, error: FAIL_ONCE[channel] };',
    '  }',
    '  return null;',
    '};',
    'electron.ipcMain.handle = (channel, listener) => {',
    '  if (channel === "localAgent:listSessions" || channel === "localAgent:listSessionsWithDeleted") {',
    '    return orig(channel, async () => {',
    `      await new Promise((r) => setTimeout(r, ${delay}));`,
    `      return { ok: true, data: ALL_SESSIONS };`,
    '    });',
    '  }',
    '  if (channel === "localAgent:getSession") return orig(channel, async (_e, id) => ({ ok: true, data: ALL_SESSIONS.find((s) => s.id === id) || null }));',
    '  if (channel === "localAgent:getProviders") return orig(channel, async () => failOnce("localAgent:getProviders") || { ok: true, data: FIRST_RUN ? SAVED_PROVIDERS : [PROVIDER] });',
    '  if (channel === "localAgent:saveProvider") return orig(channel, async (_e, input) => { const id = String(input?.id ?? "saved"); const cfg = input?.config ?? {}; SAVED_PROVIDERS.push({ id, label: id, model: String(cfg.model ?? ""), baseUrlMasked: "http://stub.local/v1", apiKeyMasked: false, apiKeyPlaintext: false, enabled: true }); return { ok: true, data: { saved: true } }; });',
    '  if (channel === "config:get") return orig(channel, async () => ({ ...CONFIG }));',
    '  if (channel === "config:save") return orig(channel, async (_e, next) => { CONFIG = { ...CONFIG, ...(next || {}) }; return { ok: true, data: CONFIG }; });',
    '  if (channel === "localAgent:probeLocalProviders") return orig(channel, async () => ({ ok: true, data: { candidates: PROBE_CANDIDATES, failures: [] } }));',
    '  if (channel === "localAgent:readRecentWorkspaces") return orig(channel, async () => ({ ok: true, data: FIRST_RUN ? [] : ["/tmp/qa-ia-ws"] }));',
    '  if (channel === "localAgent:createSession") return orig(channel, async () => ({ ok: true, data: SESSION }));',
    '  if (channel === "localAgent:sendMessage") return orig(channel, async () => failOnce("localAgent:sendMessage") || { ok: true, data: SESSION });',
    '  if (channel === "localAgent:decideApproval") return orig(channel, async () => failOnce("localAgent:decideApproval") || { ok: true, data: { ...SESSION, approvals: SESSION.approvals.map((a) => ({ ...a, status: "granted" })) } });',
    '  if (channel === "localAgent:forkSession") return orig(channel, async () => failOnce("localAgent:forkSession") || { ok: true, data: { ...SESSION, id: "qa-forked", title: "分叉会话" } });',
    '  if (channel === "localAgent:getConnectionStatus") return orig(channel, async () => ({ ok: true, data: { state: "connected", reason: "ok", message: "中台连接正常", checkedAt: "", baseUrlMasked: "http://stub.local", version: "2.1.0" } }));',
    '  if (channel === "localAgent:listWorkspaceFiles") return orig(channel, async () => ({ ok: true, data: ["README.md", "src/main.ts"] }));',
    '  if (channel === "localAgent:listWorkspaceDir") return orig(channel, async (_e, input) => {',
    '    const relDir = input && typeof input.relDir === "string" ? input.relDir : "";',
    '    const DIRS = { "": [{ name: "README.md", path: "README.md", type: "file", size: 12 }, { name: "src", path: "src", type: "dir" }], "src": [{ name: "main.ts", path: "src/main.ts", type: "file", size: 12 }] };',
    '    const entries = DIRS[relDir] || [];',
    '    return { ok: true, data: { entries, truncated: false, total: entries.length } };',
    '  });',
    '  if (channel === "localAgent:readWorkspaceFile") return orig(channel, async (_e, input) => ({ ok: true, data: { path: input.path, content: "stub content", size: 12 } }));',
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
  // 当前 IA 工作台模式下不再渲染全局 ShellSidebar，故没有 #workbench-tab；
  // 默认启动即工作台时直接复用已挂载的 #workbench-panel，否则用模式切换进入。
  const panel = win.locator('#workbench-panel');
  if (!(await panel.isVisible().catch(() => false))) {
    await win.locator('[data-testid="mode-switch-workbench"]').click();
  }
  await expect(panel).toBeVisible({ timeout: 15_000 });
  return { win, panel };
}

async function launchWith(mode, size, overrides = {}, failOnce = {}, extraSessions = []) {
  const stub = writeFixtureStub(mode, overrides, failOnce, extraSessions);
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

  test('首屏一句话启动：问候 + 大输入 + 4 条建议词，建议词真填词', async () => {
    const ctx = await launchWith('empty');
    try {
      const { panel, win } = ctx;
      await expect(panel.getByTestId('wb-empty-stage')).toBeVisible({ timeout: 15_000 });
      await expect(panel.getByTestId('wb-draft-greeting')).toBeVisible();
      await expect(panel.locator('[data-testid="wb-start-input"]')).toBeVisible({ timeout: 15_000 });
      await expect(panel.locator('[data-testid="wb-start-submit"]')).toBeDisabled();
      await expect(panel.getByTestId('wb-draft-suggestions')).toBeVisible();
      await expect(panel.locator('[data-testid^="wb-draft-suggestion-"]')).toHaveCount(4);
      for (const id of ['plan', 'risk', 'explain', 'test']) {
        await expect(panel.getByTestId(`wb-draft-suggestion-${id}`)).not.toBeEmpty();
      }
      await expect(panel.locator('[data-testid="wb-connection-status"]')).toBeVisible();
      // 当前 IA（A4 自动收起）：首启无会话也保留会话栏本体（否则看不到模式切换/会话入口），
      // 不再强制 is-rail-collapsed。断言改为「左栏在视口内且主区占据剩余宽度」。
      await expect(panel.getByTestId('wb-rail')).toBeVisible();
      const newTask = panel.getByTestId('wb-new-session');
      await expect(newTask).toHaveCount(1);
      await expect(panel.getByTestId('wb-rail').getByTestId('wb-new-session')).toBeVisible();
      await expect(panel.getByRole('button', { name: /^(新任务|New task)$/ })).toHaveCount(1);
      const width = await panel.evaluate(() => ({
        main: document.querySelector('.wb-main')?.getBoundingClientRect().width || 0,
        rail: document.querySelector('.wb-rail')?.getBoundingClientRect().width || 0,
        railLeft: document.querySelector('.wb-rail')?.getBoundingClientRect().left ?? -9999,
      }));
      expect(width.rail, `首屏左栏宽度 ${width.rail}`).toBeGreaterThan(0);
      expect(width.railLeft, `首屏左栏仍在视口内 x=${width.railLeft}`).toBeGreaterThanOrEqual(0);
      expect(width.main, `首屏主区宽度 ${width.main}`).toBeGreaterThan(width.rail);
      await win.screenshot({ path: path.join(SHOT_DIR, 'first-screen-1440x900.png') });

      // 当前 IA：workspace 选择器是 landing 的真实入口，能打开并选中最近工作区。
      const workspaceTrigger = panel.getByTestId('wb-workspace-picker-trigger');
      await expect(workspaceTrigger).toBeVisible();
      await workspaceTrigger.click();
      // Popover 内容走 portal 挂在 #workbench-panel 之外，按 window 作用域取 option；
      // landing 高级选项里还有原生 select 的 option，按 listbox 可访问名收窄。
      const workspaceOption = win.getByRole('listbox', { name: /切换工作区|Switch workspace/ })
        .getByRole('option', { name: /qa-ia-ws/ });
      await expect(workspaceOption).toBeVisible();
      await workspaceOption.click();
      await expect(workspaceTrigger).toContainText('qa-ia-ws');

      await panel.getByTestId('wb-draft-suggestion-risk').click();
      const draft = panel.getByTestId('wb-start-input');
      await expect(draft).not.toHaveValue('');
      const suggestedPrompt = await draft.inputValue();
      await expect(panel.locator('[data-testid="wb-start-submit"]')).toBeEnabled();
      await win.screenshot({ path: path.join(SHOT_DIR, 'quick-card-filled-1440x900.png') });
      // Already on the unsent landing draft: focus it without discarding the prompt.
      await newTask.click();
      await expect(draft).toHaveValue(suggestedPrompt);
      await expect(draft).toBeFocused();
    } finally {
      await ctx.close();
    }
  });

  test('首启 landing 当前 IA：问候 + 4 条建议词 + workspace 选择器 + 模型入口', async () => {
    const ctx = await launchWith('firstrun');
    try {
      const { panel, win } = ctx;
      await expect(panel.getByTestId('wb-empty-stage')).toBeVisible({ timeout: 15_000 });
      await expect(panel.getByTestId('wb-draft-greeting')).toBeVisible();
      await expect(panel.getByTestId('wb-draft-suggestions')).toBeVisible();
      await expect(panel.locator('[data-testid^="wb-draft-suggestion-"]')).toHaveCount(4);

      // 首启没有最近工作区：选择器仍必须可打开并给出「默认」工作区。
      const workspaceTrigger = panel.getByTestId('wb-workspace-picker-trigger');
      await expect(workspaceTrigger).toBeVisible();
      await workspaceTrigger.click();
      const defaultWorkspace = win.getByRole('option', { name: /默认|Default/ });
      await expect(defaultWorkspace).toBeVisible();
      await defaultWorkspace.click();
      await expect(workspaceTrigger).toBeVisible();

      // 模型入口与权限入口仍在 landing 的 composer 上。
      await expect(panel.getByTestId('wb-model-picker-trigger')).toBeVisible();
      await expect(panel.getByTestId('wb-permission-mode')).toBeVisible();
      await expect(panel.getByTestId('wb-permission-mode')).toHaveAttribute('data-mode', 'guarded');

      // 建议词是真实入口：点击后填词并允许发送。
      await panel.getByTestId('wb-draft-suggestion-plan').click();
      await expect(panel.getByTestId('wb-start-input')).not.toHaveValue('');
      await expect(panel.getByTestId('wb-start-submit')).toBeEnabled();
    } finally {
      await ctx.close();
    }
  });

  test('窄窗：新任务入口随抽屉开关移动，始终唯一且能从会话进入草稿', async () => {
    const ctx = await launchWith('session', { width: 800, height: 700 });
    try {
      const { panel } = ctx;
      await expect(panel.getByTestId('wb-session-head')).toBeVisible();
      const task = panel.getByTestId('wb-new-session');
      const namedTask = panel.getByRole('button', { name: /^(新任务|New task)$/ });
      await expect(task).toHaveCount(1);
      await expect(panel.locator('.wb-head').getByTestId('wb-new-session')).toBeVisible();
      await expect(namedTask).toHaveCount(1);
      await panel.getByTestId('wb-sidebar-toggle').click();
      await expect(task).toHaveCount(1);
      await expect(panel.getByTestId('wb-rail').getByTestId('wb-new-session')).toBeVisible();
      await expect(namedTask).toHaveCount(1);
      await task.click();
      await expect(panel.getByTestId('wb-start-input')).toBeFocused();
      await expect(panel.getByTestId('wb-session-head')).toHaveCount(0);
      await expect(task).toHaveCount(1);
      await expect(panel.locator('.wb-head').getByTestId('wb-new-session')).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test('FV-09 首启权限入口默认按需审批，首次发送后自动启用沙箱并给一次性提示', async () => {
    const ctx = await launchWith('minimal');
    try {
      const { panel, win } = ctx;
      await expect(panel.getByTestId('wb-empty-stage')).toBeVisible({ timeout: 15_000 });
      await expect(panel.locator('[data-testid^="wb-draft-suggestion-"]')).toHaveCount(4);
      const permission = panel.getByTestId('wb-permission-mode');
      await expect(permission).toBeVisible({ timeout: 15_000 });
      await expect(permission).toHaveAttribute('data-mode', 'guarded');
      await permission.click();
      const menu = panel.getByTestId('wb-permission-menu');
      await expect(menu).toBeVisible();
      await expect(menu).toContainText(/计划只读|Plan \/ read-only/);
      await expect(menu).toContainText(/全部允许|Full access/);
      await win.keyboard.press('Escape');

      await panel.locator('[data-testid="wb-start-input"]').fill('帮我梳理今天的风险');
      await panel.locator('[data-testid="wb-start-submit"]').click();
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15_000 });
      const notice = win.getByText(/已为本次任务启用沙箱执行|Sandbox execution was enabled for this task/);
      await expect(notice).toBeVisible({ timeout: 10_000 });
      await expect(notice).toHaveCount(1);
      const cfg = await win.evaluate(() => window.electronAPI.getConfig());
      expect(cfg.agentPermissionProfile).toBe('standard');
      expect(cfg.agentCodeExecution).toBe('sandbox');
    } finally {
      await ctx.close();
    }
  });

  test('会话态：对话流 + 唯一审批主卡 + 执行过程默认折叠/可展开 + Inspector 停靠', async () => {
    const ctx = await launchWith('session');
    try {
      const { panel, win } = ctx;
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15_000 });
      await expect(panel.locator('[data-testid="wb-conversation"]')).toBeVisible();
      await expect(panel.locator('[data-testid="timeline-approvals"] .wb-approval-card.is-pending')).toHaveCount(1);
      await expect(panel.locator('[data-testid="timeline-approvals"] .wb-approval-grant-btn')).toHaveCount(1);
      await expect(panel.locator('[data-testid="wb-inspector"]')).toHaveCount(0);
      // WB-07：状态符号有可访问名称；952c9a020 移除独立 .wb-pending-badge 后，
      // 「待确认」徽标（!）并入 StatusSymbol，原硬编码 text-[11px] 改为设计令牌
      // text-ui-xs（max(11px, --ui-font-size - 2.5px)），故按令牌下限与实际计算值校验。
      const statusSymbol = panel.locator('[data-session-id="qa-ia-session"] .wb-status-symbol');
      await expect(statusSymbol).toHaveAttribute('role', 'img');
      await expect(statusSymbol).toHaveAttribute('aria-label', /等待审批|Awaiting approval/);
      await expect(statusSymbol).toBeVisible();
      await expect(statusSymbol).toHaveText('!');
      const symbolFontSize = await statusSymbol.evaluate((el) => {
        const probe = document.createElement('span');
        probe.style.fontSize = 'var(--ui-text-xs)';
        el.appendChild(probe);
        const token = parseFloat(getComputedStyle(probe).fontSize);
        probe.remove();
        return { actual: parseFloat(getComputedStyle(el).fontSize), token };
      });
      expect(symbolFontSize.actual).toBeGreaterThanOrEqual(11);
      expect(symbolFontSize.actual).toBe(symbolFontSize.token);

      const details = panel.locator('[data-testid="wb-execution-details"]');
      await expect(details).not.toHaveAttribute('open', '');
      await details.locator('summary.wb-execution-toggle').click();
      await expect(details).toHaveAttribute('open', '');
      await expect(details.locator('.wb-execution-step').first()).toBeVisible();
      await win.screenshot({ path: path.join(SHOT_DIR, 'conversation-expanded-1440x900.png') });

      await panel.locator('[data-testid="wb-inspector-toggle"]').click();
      const inspector = panel.locator('[data-testid="wb-inspector"]');
      await expect(inspector).toBeVisible();
      // §11.3：1440 显式 target + >=1280 → 网格第三栏，不是 modal dialog。
      const grid = panel.locator('[data-testid="wb-grid"]');
      await expect(grid).toHaveClass(/is-inspector-docked/);
      const dockedPanels = await grid.evaluate((el) => Array.from(el.children).filter((child) => {
        const node = child;
        return node.getAttribute('data-testid') !== 'wb-backdrop' && getComputedStyle(node).display !== 'none';
      }).length);
      expect(dockedPanels).toBeGreaterThanOrEqual(3);
      await expect(inspector).not.toHaveAttribute('role', 'dialog');
      await expect(inspector).not.toHaveAttribute('aria-modal', /.*/);
      // R9：默认概览 Tab；打开时焦点落在第一个 Tab（不是 body/抽屉容器）。
      const overviewTab = inspector.locator('[data-testid="wb-inspector-tab-overview"]');
      await expect(overviewTab).toHaveAttribute('aria-selected', 'true');
      await expect(overviewTab).toBeFocused();
      await expect(inspector.locator('[role="tabpanel"]')).toHaveAttribute('aria-labelledby', /-tab-overview$/);
      // 审批摘要与导出按钮分属不同 Tab：先切 Tab 再断言可见。
      const approvalsTab = inspector.locator('[data-testid="wb-inspector-tab-approvals"]');
      await approvalsTab.click();
      await expect(approvalsTab).toHaveAttribute('aria-selected', 'true');
      await expect(inspector.locator('[data-testid="inspector-approvals-summary"]')).toBeVisible();
      await expect(inspector.locator('[role="tabpanel"]')).toHaveAttribute('aria-labelledby', /-tab-approvals$/);
      const filesTab = inspector.locator('[data-testid="wb-inspector-tab-files"]');
      await filesTab.click();
      await expect(filesTab).toHaveAttribute('aria-selected', 'true');
      await expect(inspector.locator('[data-testid="inspector-export-markdown"]')).toBeVisible();
      await expect(inspector.locator('[data-testid="inspector-revert-summary"]')).toBeVisible();
      // Esc 关闭并把焦点归还触发按钮。
      await win.keyboard.press('Escape');
      await expect(inspector).toHaveCount(0);
      await expect(panel.locator('[data-testid="wb-inspector-toggle"]')).toBeFocused();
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
      const light = await win.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg-app').trim());
      await win.evaluate(() => {
        document.documentElement.setAttribute('data-theme', 'dark');
        document.documentElement.style.colorScheme = 'dark';
      });
      await win.waitForTimeout(200);
      const dark = await win.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg-app').trim());
      expect(dark, `浅色=${light} 深色=${dark}`).not.toBe(light);
      await win.screenshot({ path: path.join(SHOT_DIR, 'dark-1440x900.png') });
    } finally {
      await ctx.close();
    }
  });

  test('键盘路径：普通 Enter 从一句话启动进入会话态（Shift+Enter 换行）', async () => {
    const ctx = await launchWith('empty');
    try {
      const { panel } = ctx;
      const input = panel.locator('[data-testid="wb-start-input"]');
      await expect(input).toBeVisible({ timeout: 15_000 });
      await input.fill('帮我梳理今天的风险');
      await input.press('Enter');
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15_000 });
    } finally {
      await ctx.close();
    }
  });

  // ── r2-conversation：对话区 UX 五条真机断言 ───────────────────────────
  test('WB-01 排队会话：待续跑提示上屏且「取消」可用', async () => {
    const ctx = await launchWith('session', { width: 1440, height: 900 }, {
      status: 'queued',
      resumeState: 'queued', resumeQueuePosition: 2, resumeQueueTotal: 3,
    });
    try {
      const { panel } = ctx;
      const hint = panel.locator('[data-testid="wb-queue-hint"]');
      await expect(hint).toBeVisible({ timeout: 15_000 });
      await expect(hint).toContainText('待恢复（第 2 位）');
      const stop = panel.locator('[data-testid="wb-send"]');
      await expect(stop).toBeVisible();
      await expect(stop).toContainText('停止');
      await expect(stop).toBeEnabled({ timeout: 15_000 });
    } finally {
      await ctx.close();
    }
  });

  test('FV-05 运行期阶段：working 行显示「阶段 · 耗时」，耗时节点不参与播报且每秒推进', async () => {
    const now = new Date().toISOString();
    const ctx = await launchWith('session', { width: 1440, height: 900 }, {
      status: 'running',
      updatedAt: now,
      approvals: [],
      steps: [
        { seq: 1, kind: 'user', summary: '观察运行期阶段', timestamp: now },
        {
          seq: 2, kind: 'tool', summary: '第 1 轮请求沙箱试跑', timestamp: now, toolName: 'local.trialRun',
          toolPart: { tool: 'local.trialRun', status: 'running' },
        },
      ],
    });
    try {
      const { panel, win } = ctx;
      const working = panel.locator('[data-testid="wb-working"]');
      await expect(working).toBeVisible({ timeout: 15_000 });
      await expect(working).toHaveAttribute('role', 'status');
      await expect(working).toHaveAttribute('aria-live', 'polite');
      await expect(working).toHaveAttribute('data-stage', 'trial');
      await expect(working.locator('.wb-working-stage')).toHaveText('正在试跑');
      const elapsed = working.locator('.wb-working-elapsed');
      await expect(elapsed).toHaveAttribute('aria-hidden', 'true');
      await expect(elapsed).toHaveText(/· (?:\d+s|\d+m \d{2}s)/);
      const first = await elapsed.textContent();
      await win.waitForTimeout(1200);
      const second = await elapsed.textContent();
      expect(second, `耗时未每秒推进：${first} -> ${second}`).not.toBe(first);
      await win.screenshot({ path: path.join(SHOT_DIR, 'r8-progress-working-stage.png') });
    } finally {
      await ctx.close();
    }
  });

  test('WB-09 失败卡：正文直出根因，会话头不再有第二个「重新发起」', async () => {
    const root = 'spawn npm ENOENT：解释器未就绪';
    const ctx = await launchWith('session', { width: 1440, height: 900 }, {
      status: 'failed', error: `${root}\n完整错误第二段`,
      lastFailure: { code: 'unknown', stage: 'run', hint: root, retryable: true },
    });
    try {
      const { panel } = ctx;
      const card = panel.locator('[data-testid="failure-card"]');
      await expect(card).toBeVisible({ timeout: 15_000 });
      await expect(card).toContainText('spawn npm ENOENT');
      await expect(panel.locator('[data-testid="timeline-relaunch"]')).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

  test('FV-01 失败卡：lastFailure 跨桥投影后按 code 给类型化 CTA', async () => {
    const ctx = await launchWith('session', { width: 1440, height: 900 }, {
      status: 'failed',
      error: 'llm relay 不可用：fetch failed',
      approvals: [],
      lastFailure: {
        code: 'llm_unreachable', stage: 'preflight', retryable: true,
        hint: '模型服务不可达，检查连接后重试',
      },
    });
    try {
      const { panel } = ctx;
      const card = panel.locator('[data-testid="failure-card"]');
      await expect(card).toBeVisible({ timeout: 15_000 });
      await expect(card).toContainText('模型服务不可达');
      await expect(card.getByRole('button', { name: '去配置模型' })).toBeVisible();
      // 原始错误只在技术细节里，主文案不直出 error。
      await expect(card.locator('p')).not.toContainText('fetch failed');
    } finally {
      await ctx.close();
    }
  });

  test('FV-02 完成态：结论产物进入改动入口，action row 与 Inspector 同口径', async () => {
    const steps = [
      { seq: 1, kind: 'user', summary: '生成两个文件', timestamp: NOW },
      {
        seq: 2, kind: 'assistant', summary: '已完成：生成两个文件', timestamp: NOW,
        detail: '已创建/修改 2 个文件：main.js、verify.js；试跑 1 轮通过，验收通过。',
      },
    ];
    const ctx = await launchWith('session', { width: 1440, height: 900 }, {
      status: 'succeeded', steps, approvals: [],
    });
    try {
      const { panel } = ctx;
      const entry = panel.locator('[data-testid="wb-changes-entry"]');
      await expect(entry).toBeVisible({ timeout: 15_000 });
      await expect(entry).toContainText('2');
      await expect(panel.locator('[data-testid="wb-result-actions"]')).toBeVisible();
      await expect(panel.locator('[data-testid="wb-result-view-artifacts"]')).toBeVisible();
      await expect(panel.locator('[data-testid="wb-result-copy"]')).toBeVisible();

      await panel.locator('[data-testid="wb-inspector-toggle"]').click();
      const inspector = panel.locator('[data-testid="wb-inspector"]');
      // R9：「本会话改动清单」在「文件与改动」Tab。
      await inspector.locator('[data-testid="wb-inspector-tab-files"]').click();
      await expect(inspector.locator('[data-testid="inspector-revert-summary"]')).toContainText('改动 0 · 产物 2');
      await expect(inspector.locator('[data-testid="inspector-changed-paths"]')).toContainText('main.js');
      await expect(inspector.locator('[data-testid="inspector-changed-paths"]')).toContainText('verify.js');
    } finally {
      await ctx.close();
    }
  });

  test('WB-06 800×600 待审批：审批卡标题在视口内（不滚到底）', async () => {
    // 追加 6 条助手消息把审批卡推到滚动区下方——修复前「滚到底」必然把标题顶出视口。
    const ctx = await launchWith('session', { width: 800, height: 600 }, {
      steps: [
        ...SESSION.steps,
        ...Array.from({ length: 6 }, (_, i) => ({
          seq: 4 + i, kind: 'assistant', timestamp: NOW,
          summary: `补充结论 ${i + 1}：用于把审批卡推到视口下方的长文本。`,
        })),
      ],
    });
    try {
      const { panel, win } = ctx;
      await expect(panel.locator('[data-testid="timeline-approvals"] .wb-approval-card.is-pending')).toBeVisible({ timeout: 15_000 });
      await win.waitForTimeout(800);
      const tops = await panel.evaluate(() => {
        const card = document.querySelector('[data-testid="timeline-approvals"] .wb-approval-card.is-pending');
        // 当前审批卡有两条渲染路径：ConversationStep（.wb-approval-head/.wb-approval-*）
        // 与 WorkbenchDock（标题为 article 直接子 p，操作为 decision row）。
        // 两种 DOM 都按同一语义取值，断言仍是「标题/操作在 800×600 视口内」。
        const pick = (el) => {
          return el ? el.getBoundingClientRect().top : -9999;
        };
        return {
          title: pick(
            card?.querySelector('.wb-approval-title')
              ?? Array.from(card?.children ?? []).find((node) => node.tagName === 'P'),
          ),
          action: pick(
            card?.querySelector('.wb-approval-action-title')
              ?? card?.querySelector('[data-wb-approval-row="decision"]'),
          ),
        };
      });
      expect(tops.title, `审批卡标题 top=${tops.title}`).toBeGreaterThanOrEqual(0);
      expect(tops.action, `审批卡操作标题 top=${tops.action}`).toBeGreaterThanOrEqual(0);
      await win.screenshot({ path: path.join(SHOT_DIR, 'r2-conv-approval-800.png') });
    } finally {
      await ctx.close();
    }
  });

  test('WB-04/14 composer 添加文件：弹层列文件，chip 可访问名含「移除」', async () => {
    const ctx = await launchWith('session', { width: 1440, height: 900 });
    try {
      const { panel } = ctx;
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible({ timeout: 15_000 });
      // R29 懒加载默认：根目录只有 README.md + src(dir)，先在 Inspector 文件树展开 src
      // 才会加载 src/main.ts（listWorkspaceDir 单层），随后 composer 文件弹层可见它。
      await panel.locator('[data-testid="wb-inspector-toggle"]').click();
      const inspector = panel.locator('[data-testid="wb-inspector"]');
      await expect(inspector).toBeVisible({ timeout: 10_000 });
      await inspector.locator('[data-testid="wb-inspector-tab-files"]').click();
      const srcDir = inspector.locator('[data-testid="file-tree-dir"][data-path="src"]');
      await expect(srcDir).toBeVisible({ timeout: 10_000 });
      // 目录行标了 aria-disabled（禁止拖入输入框）但仍可点击展开，绕过 enabled 检查。
      await srcDir.click({ force: true });
      await expect(inspector.locator('[data-testid="file-tree-file"][data-path="src/main.ts"]')).toBeVisible({ timeout: 10_000 });
      const add = panel.locator('[data-testid="wb-add-file"]');
      await expect(add).toBeVisible();
      await add.click();
      const picker = panel.locator('[data-testid="wb-file-picker"]');
      await expect(picker).toBeVisible();
      await expect(picker).toContainText('src/main.ts');
      await picker.locator('input[type="checkbox"]').first().check();
      const chip = panel.locator('.wb-file-chip').filter({ hasText: 'README.md' });
      await expect(chip).toHaveCount(1, { timeout: 15_000 });
      await expect(chip).toHaveAttribute('aria-label', /移除.*README\.md/);
      await expect(chip).toContainText('已就绪');
      await ctx.win.screenshot({ path: path.join(SHOT_DIR, 'r2-conv-file-entry.png') });
    } finally {
      await ctx.close();
    }
  });

  test('R4 rail 搜索无命中与状态筛选：主区唯一反馈面 + 清空出口（稳定锚点）', async () => {
    const ctx = await launchWith('session', { width: 1440, height: 900 });
    try {
      const { panel } = ctx;
      await panel.locator('[data-testid="wb-workspace-search"]').click();
      const search = panel.locator('[data-testid="wb-search"]');
      const rows = panel.locator('.wb-session-row');
      await expect(search).toBeVisible({ timeout: 15_000 });
      await expect(rows).toHaveCount(1);

      // 无命中：当前 IA 只在主区渲染唯一反馈面，左栏不再重复「没有匹配」。
      await search.fill('zzzzz-no-match-r4');
      const noMatch = panel.getByTestId('wb-main-filtered-out');
      await expect(noMatch).toBeVisible();
      // 当前已选中会话时主区用「当前会话不在筛选结果中」文案；无选中会话才用「没有匹配的会话」。
      await expect(noMatch).toContainText(/当前会话不在筛选结果中|没有匹配的会话|This session is hidden by your filter|No matching sessions/);
      const mainClear = panel.getByTestId('wb-empty-clear-filter');
      await expect(mainClear).toHaveText(/清空搜索|Clear search/);
      await expect(rows).toHaveCount(0);
      // 有会话但没搜到：折叠判据走 firstRun，不得把左栏收起来
      await expect(panel.locator('.localwb.is-rail-collapsed')).toHaveCount(0);

      await search.fill('');
      await expect(search).toHaveValue('');
      await expect(rows).toHaveCount(1);
      await expect(panel.getByTestId('wb-main-filtered-out')).toHaveCount(0);
      // 关闭搜索 overlay，露出当前 IA 的筛选入口。
      await search.press('Escape');
      await expect(panel.getByTestId('wb-workspace-filter')).toBeVisible();
      await panel.getByTestId('wb-workspace-filter').click();
      await expect(panel.getByTestId('wb-filter-panel')).toBeVisible();

      const filterAll = panel.locator('[data-testid="wb-status-filter-all"]');
      const filterWaiting = panel.locator('[data-testid="wb-status-filter-waiting_approval"]');
      const filterFailed = panel.locator('[data-testid="wb-status-filter-failed"]');
      await expect(filterAll).toHaveAttribute('aria-pressed', 'true');
      await expect(filterWaiting.locator('.wb-status-filter-count')).toHaveText('1');
      await expect(filterFailed.locator('.wb-status-filter-count')).toHaveText('0');
      await filterWaiting.click();
      await expect(filterWaiting).toHaveAttribute('aria-pressed', 'true');
      await expect(rows).toHaveCount(1);
      await filterFailed.click();
      await expect(rows).toHaveCount(0);
      await expect(panel.getByTestId('wb-main-filtered-out')).toBeVisible();
      const resetFilter = panel.getByTestId('wb-empty-clear-filter');
      await expect(resetFilter).toHaveText(/重置筛选|Reset filter/);
      await resetFilter.click();
      await expect(rows).toHaveCount(1);
    } finally {
      await ctx.close();
    }
  });

  test('窄窗筛选弹层：多选归入同一入口、可以键盘滚动和重置', async () => {
    const ctx = await launchWith('session', { width: 800, height: 560 });
    try {
      const { panel, win } = ctx;
      await panel.getByTestId('wb-sidebar-toggle').click();
      const trigger = panel.getByTestId('wb-workspace-filter');
      const filter = panel.getByTestId('wb-filter-panel');
      const facets = filter.getByTestId('wb-rail-chips');
      const scope = panel.getByTestId('wb-rail-scope');
      await expect(facets).toBeHidden();
      await expect(scope).toHaveCount(0);
      await trigger.focus();
      await win.keyboard.press('Enter');
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      await expect(filter.getByTestId('wb-status-filter-all')).toBeFocused();
      await win.keyboard.press('Tab');
      const sessions = facets.getByTestId('wb-rail-kind-session');
      await expect(sessions).toBeFocused();
      await win.keyboard.press('Space');
      await expect(sessions).toHaveAttribute('aria-pressed', 'true');
      await expect(trigger).toHaveAttribute('aria-pressed', 'true');
      await expect(scope).toContainText(/会话|Sessions/);

      const sort = filter.getByTestId('wb-rail-sort').getByRole('button').nth(1);
      await sort.scrollIntoViewIfNeeded();
      const room = await filter.evaluate((el) => ({
        bottom: el.getBoundingClientRect().bottom, viewport: window.innerHeight,
        scrolled: el.scrollTop > 0,
        undersized: [...el.querySelectorAll('button')].filter((button) => button.getBoundingClientRect().height < 24).length,
      }));
      expect(room.bottom).toBeLessThanOrEqual(room.viewport);
      expect(room.scrolled).toBe(true);
      expect(room.undersized).toBe(0);
      await sort.focus();
      await win.keyboard.press('Escape');
      await expect(filter).toBeHidden();
      await expect(trigger).toBeFocused();

      await trigger.click();
      await expect(sessions).toHaveAttribute('aria-pressed', 'true');
      await filter.getByTestId('wb-rail-reset-filters').click();
      await expect(filter).toBeHidden();
      await expect(trigger).toBeFocused();
      await expect(trigger).toHaveAttribute('aria-pressed', 'false');
      await expect(scope).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

  test('R5 REG-02 状态筛选联动主区：失败筛选自动选中可见失败会话', async () => {
    const failed = {
      ...SESSION,
      id: 'qa-failed-filter-1',
      title: '失败会话：汇总 yesterday 数据',
      goal: 'failed filter fixture',
      status: 'failed',
      approvals: [],
      error: 'spawn npm ENOENT',
    };
    const ctx = await launchWith(
      'session',
      { width: 1440, height: 900 },
      { status: 'running', title: '执行中的会话', goal: 'running filter fixture', approvals: [] },
      {},
      [failed],
    );
    try {
      const { panel, win } = ctx;
      await expect(panel.locator('.wb-session-row')).toHaveCount(2, { timeout: 15_000 });
      // 默认选中项由「最近会话」决定，fixture 里失败会话更新时间更晚，不能假设
      // 启动即落在 running 会话上；先显式选中，再断言失败筛选会接管主区。
      await panel.locator('.wb-session-row[data-session-id="qa-ia-session"]').click();
      await expect(panel.locator('[data-testid="wb-session-head"]')).toContainText('执行中的会话');
      await expect(panel.locator('.wb-session-row.is-active')).toHaveAttribute('data-session-id', 'qa-ia-session');

      // 当前 IA 的状态筛选在筛选面板内，需先点漏斗打开面板再操作。
      await panel.getByTestId('wb-workspace-filter').click();
      await expect(panel.getByTestId('wb-filter-panel')).toBeVisible();
      await panel.locator('[data-testid="wb-status-filter-failed"]').click();
      await expect(panel.locator('.wb-session-row')).toHaveCount(1);
      await expect(panel.locator('.wb-session-row.is-active')).toHaveAttribute('data-session-id', failed.id);
      await expect(panel.locator('[data-testid="wb-session-head"]')).toContainText(failed.title);
      await win.screenshot({ path: path.join(SHOT_DIR, 'r5-reg02-status-filter-linked.png') });
    } finally {
      await ctx.close();
    }
  });

  // ── r5-error-recovery：GAP-04 错误态必须有可点的下一步（稳定锚点） ──────
  test('R5 send 失败：错误卡给「重试」，点击后回到可操作态并真实重发', async () => {
    const ctx = await launchWith('session', { width: 1440, height: 900 }, { status: 'idle', approvals: [] }, {
      'localAgent:sendMessage': '连接失败（timeout）',
    });
    try {
      const { panel } = ctx;
      const input = panel.locator('.wb-composer-input');
      await expect(input).toBeVisible({ timeout: 15_000 });
      await input.fill('继续执行');
      await panel.locator('[data-testid="wb-send"]').click();
      const card = panel.locator('[data-testid="wb-action-error"]');
      await expect(card).toBeVisible();
      await expect(card).toContainText('连接失败');
      await expect(card.locator('[data-testid="wb-action-error-retry"]')).toBeVisible();
      await card.locator('[data-testid="wb-action-error-retry"]').click();
      await expect(card).toHaveCount(0);
      await expect(input).toHaveValue('');
    } finally {
      await ctx.close();
    }
  });

  test('R5 审批失败：错误卡给「重试 + 打开配置」，重试复用同一决策', async () => {
    const ctx = await launchWith('session', { width: 1440, height: 900 }, {}, {
      'localAgent:decideApproval': '权限不足：denied by policy',
    });
    try {
      const { panel } = ctx;
      await expect(panel.locator('[data-testid="timeline-approvals"] .wb-approval-card.is-pending')).toBeVisible({ timeout: 15_000 });
      await panel.locator('[data-testid="timeline-approvals"] .wb-approval-card .wb-approval-grant-btn').click();
      const card = panel.locator('[data-testid="wb-action-error"]');
      await expect(card).toBeVisible();
      await expect(card.locator('[data-testid="wb-action-error-retry"]')).toBeVisible();
      await expect(card.locator('[data-testid="wb-action-error-config"]')).toBeVisible();
      await card.locator('[data-testid="wb-action-error-retry"]').click();
      await expect(card).toHaveCount(0);
      await expect(panel.locator('[data-testid="timeline-approvals"] .wb-approval-card.is-pending')).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

  test('R5 审批失败：「打开配置」真实切到配置 tab', async () => {
    const ctx = await launchWith('session', { width: 1440, height: 900 }, {}, {
      'localAgent:decideApproval': '权限不足：denied by policy',
    });
    try {
      const { panel, win } = ctx;
      await expect(panel.locator('[data-testid="timeline-approvals"] .wb-approval-card.is-pending')).toBeVisible({ timeout: 15_000 });
      await panel.locator('[data-testid="timeline-approvals"] .wb-approval-card .wb-approval-grant-btn').click();
      const card = panel.locator('[data-testid="wb-action-error"]');
      await expect(card).toBeVisible();
      await card.locator('[data-testid="wb-action-error-config"]').click();
      await expect(win.locator('#config-panel')).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test('R5 分叉失败：错误卡原位重试同一 stepId', async () => {
    const ctx = await launchWith('session', { width: 1440, height: 900 }, {
      status: 'running',
      steps: SESSION.steps.map((step, index) => ({ ...step, stepId: `qa-step-${index + 1}` })),
    }, {
      'localAgent:forkSession': '分叉服务暂时不可用',
    });
    try {
      const { panel } = ctx;
      const details = panel.locator('[data-testid="wb-execution-details"]');
      await expect(details).toBeVisible({ timeout: 15_000 });
      await details.locator('summary.wb-execution-toggle').click();
      await panel.locator('[data-testid="step-action-menu"]').first().click();
      await panel.locator('[data-testid="step-action-fork"]').first().click();
      const card = panel.locator('[data-testid="wb-fork-error"]');
      await expect(card).toBeVisible();
      await expect(card.locator('[data-testid="wb-fork-error-retry"]')).toBeVisible();
      await card.locator('[data-testid="wb-fork-error-retry"]').click();
      await expect(card).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

  test('R5 provider 加载失败：左栏「重试加载模型」真实触发 bootstrap 并清除错误', async () => {
    const ctx = await launchWith('session', { width: 1440, height: 900 }, {}, {
      'localAgent:getProviders': '模型服务不可用',
    });
    try {
      const { panel } = ctx;
      const alert = panel.locator('[data-testid="wb-provider-error"]');
      await expect(alert).toBeVisible({ timeout: 15_000 });
      const retry = alert.locator('[data-testid="wb-provider-retry"]');
      await expect(retry).toHaveText(/重试加载模型|Retry loading models/);
      await retry.click();
      await expect(alert).toHaveCount(0);
      await expect(panel.locator('[data-testid="wb-session-head"]')).toBeVisible();
    } finally {
      await ctx.close();
    }
  });
});
