// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1082 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Desktop Main/Preload P0/P1 修复与升级回归自检（覆盖全部 9 项改造）：
 *  1. [P0 #2] log:read-file IPC + preload readLogFile（域校验 / .log 闸 / 增量尾读 / 缺失处理）
 *  2. [P1 #3/#4] Quick-Ask tab/playbookId 归一 + statusWin #employee 放行 / popout #employee 拦截
 *  3. [P1 #6] macOS app.on('activate') 接线与隐藏 quickAskWindow 忽略语义
 *  4. [P1 #7] 安全可见对话框父窗选择（绝不挂载到隐藏/浮层 quickAskWindow + 4 处替换守卫）
 *  5. [P1 #8] Notifier 专注/勿扰模式（all / critical_only / silent_digest + 自动过期）+ preload setFocusMode
 *  6. [P1 #9] 员工 SSE 终态鉴权/403/404 零重试 + auth.invalidateSession() 停止活跃流
 *  7. [Upgrade R9 #8] 引用计数 PowerHoldManager（幂等/多源/异常兜底/退出释放）
 *  8. [Upgrade R9 #4] TrayManager 快捷动作（Quick-Ask + 勿扰 30m/关闭 + 签名差分零闪烁）
 *  9. [Upgrade R14 #3] Git Hunk 写操作（真实 git 仓库 stageHunk/unstageHunk/revertHunk + 审计 + 安全拒止）
 *
 * Run via:
 *   node apps/executor-desktop/tests/desktop-main-upgrades.selftest.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_ROOT = path.resolve(__dirname, '..');
const ts = require(path.join(DESKTOP_ROOT, 'node_modules', 'typescript'));

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

function loadTs(relPath, mocks = {}) {
  const filePath = path.isAbsolute(relPath) ? relPath : path.join(DESKTOP_ROOT, relPath);
  const source = fs.readFileSync(filePath, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  const customRequire = (id) => {
    if (Object.prototype.hasOwnProperty.call(mocks, id)) return mocks[id];
    if (id.startsWith('node:') || id === 'fs' || id === 'path' || id === 'os' || id === 'crypto' || id === 'child_process' || id === 'url') {
      return require(id);
    }
    throw new Error(`unexpected require in selftest (${path.basename(filePath)}): ${id}`);
  };
  new Function('exports', 'module', 'require', '__filename', '__dirname', 'process', js)(
    mod.exports,
    mod,
    customRequire,
    filePath,
    path.dirname(filePath),
    process,
  );
  return mod.exports;
}

function loadPreloadApi(onInvoke) {
  let exposed = null;
  const bridgeArgs = loadTs('src/preload/bridge-args.ts');
  const localAppControlView = loadTs('src/preload/local-app-control-view.ts');
  const switchTabBuffer = loadTs('src/main/switch-tab-buffer.ts');
  loadTs('src/preload/index.ts', {
    electron: {
      contextBridge: {
        exposeInMainWorld(key, api) {
          if (key === 'electronAPI') exposed = api;
        },
      },
      ipcRenderer: {
        sendSync: () => null,
        on: () => undefined,
        removeListener: () => undefined,
        invoke: (channel, ...args) => onInvoke(channel, ...args),
      },
      webUtils: { getPathForFile: () => '' },
    },
    './bridge-args': bridgeArgs,
    './local-app-control-view': localAppControlView,
    '../main/switch-tab-buffer': switchTabBuffer,
  });
  assert.ok(exposed, 'preload must expose electronAPI');
  return exposed;
}

// ── 1. [P0 #2] log:read-file IPC + preload readLogFile ───────────────────────

async function testLogReadFile() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-log-read-file-'));
  try {
    const userDataDir = path.join(base, 'userdata');
    const workDir = path.join(base, 'workdir');
    const desktopLogDir = path.join(userDataDir, 'logs');
    const taskLogDir = path.join(workDir, 'logs', '2026-12-26');
    const outsideDir = path.join(base, 'outside');
    fs.mkdirSync(desktopLogDir, { recursive: true });
    fs.mkdirSync(taskLogDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const desktopLog = path.join(desktopLogDir, 'executor-2026-12-26.log');
    const taskLog = path.join(taskLogDir, 'exec-1.log');
    const txtInDomain = path.join(desktopLogDir, 'notes.txt');
    const envInDomain = path.join(desktopLogDir, '.env');
    const dirWithLogExt = path.join(desktopLogDir, 'folder.log');
    const outsideLog = path.join(outsideDir, 'secret.log');

    fs.writeFileSync(desktopLog, 'line-1\nline-2\n', 'utf8');
    fs.writeFileSync(taskLog, 'task-a\ntask-b\ntask-c\n', 'utf8');
    fs.writeFileSync(txtInDomain, 'should-not-read\n', 'utf8');
    fs.writeFileSync(envInDomain, 'SECRET=1\n', 'utf8');
    fs.mkdirSync(dirWithLogExt, { recursive: true });
    fs.writeFileSync(outsideLog, 'outside-secret\n', 'utf8');

    const handlers = new Map();
    const distMain = path.join(DESKTOP_ROOT, 'dist', 'main');
    const ipcSenderGuard = require(path.join(distMain, 'ipc-sender-guard.js'));
    const pathDomain = require(path.join(distMain, 'path-domain.js'));
    const logTailScan = require(path.join(distMain, 'log-tail-scan.js'));

    const electronMock = {
      app: {
        getPath: (name) => (name === 'userData' ? userDataDir : base),
        getLocale: () => 'zh-CN',
        getVersion: () => '1.12.4',
        isPackaged: false,
      },
      dialog: {
        showMessageBox: async () => ({ response: 0 }),
        showSaveDialog: async () => ({ canceled: true }),
        showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      },
      ipcMain: {
        handle: (channel, fn) => handlers.set(channel, fn),
        on: () => undefined,
      },
      shell: { openPath: async () => '', showItemInFolder: () => undefined },
      BrowserWindow: {
        getFocusedWindow: () => null,
        getAllWindows: () => [],
        fromWebContents: () => null,
      },
      clipboard: { writeText: () => undefined },
    };

    const fakeFocusLog = [];
    const fakeTrayFocus = [];
    let currentFakeFocus = { mode: 'all', untilMs: null };
    const fakeNotifier = {
      getLastFailure: () => null,
      getFocusMode: () => currentFakeFocus,
      setFocusMode: (input) => {
        currentFakeFocus = input;
        fakeFocusLog.push(input);
        return input;
      },
    };
    const fakeTray = {
      setFocusMode: (state) => fakeTrayFocus.push(state),
      rebuildMenu: () => undefined,
      refreshAutoLaunch: async () => false,
    };

    const rendererIndex = path.join(base, 'index.html');
    fs.writeFileSync(rendererIndex, '<html></html>', 'utf8');

    const explicitMocks = {
      electron: electronMock,
      http: require('node:http'),
      https: require('node:https'),
      path,
      fs,
      os,
      './index': {
        configStore: {
          get: (k) => (k === 'workDir' ? workDir : k === 'uiLanguage' ? 'zh' : undefined),
          getAll: () => ({ workDir }),
          getAllMasked: () => ({ workDir }),
          save: () => undefined,
        },
        executorProcess: { getStatus: () => 'stopped', isRunning: () => false },
        fileWatchTriggerManager: {
          listRules: () => [],
          getAllRuleStatuses: () => [],
          getRecentTriggers: () => [],
          syncRules: () => ({ activeCount: 0, pausedCount: 0, totalCount: 0, rejected: [] }),
          simulateEvent: (ruleId, relativePath) => ({
            ok: true,
            ruleId,
            wouldTrigger: false,
            reason: 'rule_not_found',
            normalizedPath: relativePath,
            matchedPattern: null,
            ignoredByPattern: null,
            cooldownRemainingMs: 0,
            remainingHourlyQuota: 0,
            payload: null,
          }),
          clearRecentTriggers: () => undefined,
        },
        getAgentHostStatus: () => ({ enabled: false }),
        getSafeDialogParentWindow: () => null,
        heartbeat: { start: () => undefined, stop: () => undefined },
        notifier: fakeNotifier,
        quitGuard: { markConfirmed: () => undefined, notifyWorkDrained: () => false },
        syncAgentHostWithConfig: () => undefined,
        syncNotifierWithConfig: () => undefined,
        trayManager: fakeTray,
        windowManager: { getStatusWindow: () => null },
      },
      './local-agent/ipc': { registerLocalAgentIpcHandlers: () => undefined },
      './acf-console/ipc': { registerAcfConsoleIpcHandlers: () => undefined },
      './personal-node/ipc': { registerPersonalNodeIpcHandlers: () => undefined },
      './executor-health-ipc': {
        registerExecutorHealthIpcHandlers: () => undefined,
        createExecutorHealthRuntimeDeps: () => ({}),
      },
      './diagnostics-ipc': { registerDiagnosticsBundleIpcHandler: () => undefined },
      './global-shortcut-ipc': { registerGlobalShortcutIpcHandlers: () => undefined },
      './autolaunch': { setAutoLaunchEnabled: async () => false, getAutoLaunchEnabled: async () => false },
      './updater': {
        checkForUpdatesUserInitiated: async () => ({}),
        cancelDownload: () => undefined,
        downloadUpdate: async () => ({}),
        readDarwinSignature: () => null,
        quitAndInstall: () => undefined,
        resolveUpdaterCheckSupport: () => ({ ok: false }),
      },
      './window-manager': { resolveRendererIndex: () => rendererIndex },
      './workbench-window': { setWorkbenchResolvedTheme: () => undefined, refreshWorkbenchConfig: () => undefined },
      './quick-ask-window': { setQuickAskResolvedTheme: () => undefined },
      './executor-process': { resolveBundledUvPath: () => null, resolveInterpretersDir: () => null },
      './logger': {
        default: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
        debug: () => undefined,
        applyLogLevel: () => undefined,
      },
      './notifier': {
        normalizeNotifierFocusMode: (raw) => {
          if (!raw || typeof raw !== 'object') return null;
          if (!['all', 'critical_only', 'silent_digest'].includes(raw.mode)) return null;
          if (raw.mode === 'all') return { mode: 'all', untilMs: null };
          return { mode: raw.mode, untilMs: raw.untilMs ?? null };
        },
      },
    };

    const ipcHandlersSource = fs.readFileSync(path.join(DESKTOP_ROOT, 'src', 'main', 'ipc-handlers.ts'), 'utf8');
    const ipcHandlersJs = ts.transpileModule(ipcHandlersSource, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    }).outputText;
    const ipcHandlersMod = { exports: {} };
    new Function('exports', 'module', 'require', '__filename', '__dirname', 'process', ipcHandlersJs)(
      ipcHandlersMod.exports,
      ipcHandlersMod,
      (id) => {
        if (Object.prototype.hasOwnProperty.call(explicitMocks, id)) return explicitMocks[id];
        if (id.startsWith('./')) {
          return require(path.join(distMain, `${id.slice(2)}.js`));
        }
        return require(id);
      },
      path.join(DESKTOP_ROOT, 'src', 'main', 'ipc-handlers.ts'),
      path.join(DESKTOP_ROOT, 'src', 'main'),
      process,
    );
    const ipcHandlersExports = ipcHandlersMod.exports;

    ipcHandlersExports.registerIpcHandlers();
    const trustedEvent = {
      senderFrame: { url: `file://${rendererIndex}`, parent: null, isDestroyed: () => false },
      sender: { isDestroyed: () => false, mainFrame: null },
    };
    trustedEvent.sender.mainFrame = trustedEvent.senderFrame;

    const readLogFileHandler = handlers.get('log:read-file');
    assert.ok(readLogFileHandler, 'log:read-file handler must be registered');

    const res1 = await readLogFileHandler(trustedEvent, desktopLog, 0);
    assert.deepEqual(res1.lines, ['line-1', 'line-2']);
    assert.equal(res1.totalLines, 2);
    assert.equal(res1.missing, undefined);

    // Incremental append read
    fs.appendFileSync(desktopLog, 'line-3\n', 'utf8');
    const resInc = await readLogFileHandler(trustedEvent, desktopLog, res1.totalLines);
    assert.deepEqual(resInc.lines, ['line-3']);
    assert.equal(resInc.totalLines, 3);

    // Task log in workDir/logs/YYYY-MM-DD/
    const taskRes = await readLogFileHandler(trustedEvent, taskLog, 0);
    assert.deepEqual(taskRes.lines, ['task-a', 'task-b', 'task-c']);
    assert.equal(taskRes.totalLines, 3);

    // Missing .log inside allowed domain
    const missingRes = await readLogFileHandler(trustedEvent, path.join(desktopLogDir, 'does-not-exist.log'), 0);
    assert.equal(missingRes.missing, true);
    assert.deepEqual(missingRes.lines, []);
    assert.equal(missingRes.totalLines, 0);

    // Outside allowed domain -> rejected
    const outsideRes = await readLogFileHandler(trustedEvent, outsideLog, 0);
    assert.equal(outsideRes.missing, true);
    assert.ok(outsideRes.error);

    // Traversal -> rejected
    const travRes = await readLogFileHandler(trustedEvent, path.join(desktopLogDir, '../../outside/secret.log'), 0);
    assert.equal(travRes.missing, true);
    assert.ok(travRes.error);

    // Non-.log extension inside allowed domain -> rejected (.txt, .env, directory)
    for (const badTarget of [txtInDomain, envInDomain, dirWithLogExt]) {
      const badRes = await readLogFileHandler(trustedEvent, badTarget, 0);
      assert.equal(badRes.missing, true);
      assert.ok(badRes.error, `expected error for ${badTarget}`);
      assert.deepEqual(badRes.lines, []);
    }

    // Focus mode IPC registered & wired (both read & write)
    const getFocusHandler = handlers.get('notifier:get-focus-mode');
    assert.ok(getFocusHandler, 'notifier:get-focus-mode handler must be registered');
    const setFocusHandler = handlers.get('notifier:set-focus-mode');
    assert.ok(setFocusHandler, 'notifier:set-focus-mode handler must be registered');
    const until = Date.now() + 60_000;
    const focusOk = await setFocusHandler(trustedEvent, { mode: 'critical_only', untilMs: until });
    assert.deepEqual(focusOk, { ok: true, mode: 'critical_only', untilMs: until });
    assert.equal(fakeFocusLog.length, 1);
    assert.equal(fakeTrayFocus.length, 1);
    const readBackFocus = await getFocusHandler(trustedEvent);
    assert.deepEqual(readBackFocus, { ok: true, mode: 'critical_only', untilMs: until });
    const focusBad = await setFocusHandler(trustedEvent, { mode: 'invalid', untilMs: null });
    assert.equal(focusBad.ok, false);

    // Wave 55 DESKTOP-2 & DESKTOP-3 IPC channels registered on GuardedIpcMain
    for (const ch of [
      'vault:export',
      'vault:inspect',
      'vault:import',
      'fileTriggers:list',
      'fileTriggers:sync',
      'fileTriggers:simulate',
      'fileTriggers:clearHistory',
      'fileTriggers:pickDirectory',
    ]) {
      assert.ok(handlers.has(ch), `expected guarded IPC handler: ${ch}`);
    }
    const listTriggersRes = await handlers.get('fileTriggers:list')(trustedEvent);
    assert.equal(listTriggersRes.ok, true);
    assert.deepEqual(listTriggersRes.rules, []);
    const weakVaultExport = await handlers.get('vault:export')(trustedEvent, { passphrase: 'short' });
    assert.equal(weakVaultExport.ok, false);
    assert.equal(weakVaultExport.code, 'WEAK_PASSPHRASE');

    // Preload surface verification
    const invokes = [];
    const api = loadPreloadApi(async (channel, ...args) => {
      invokes.push({ channel, args });
      return { ok: true, lines: [], totalLines: 0 };
    });
    await api.readLogFile(desktopLog, 12);
    assert.deepEqual(invokes[0], { channel: 'log:read-file', args: [desktopLog, 12] });

    await api.setFocusMode({ mode: 'silent_digest', untilMs: until });
    assert.deepEqual(invokes[1], {
      channel: 'notifier:set-focus-mode',
      args: [{ mode: 'silent_digest', untilMs: until }],
    });
    await api.getFocusMode();
    assert.deepEqual(invokes[2], { channel: 'notifier:get-focus-mode', args: [] });
    assert.equal(typeof api.onFocusModeChanged, 'function', 'preload must expose onFocusModeChanged');
    assert.equal(typeof api.exportVault, 'function', 'preload must expose exportVault');
    assert.equal(typeof api.inspectVault, 'function', 'preload must expose inspectVault');
    assert.equal(typeof api.importVault, 'function', 'preload must expose importVault');
    assert.equal(typeof api.fileTriggers?.list, 'function', 'preload must expose fileTriggers.list');
    assert.equal(typeof api.fileTriggers?.sync, 'function', 'preload must expose fileTriggers.sync');
    assert.equal(typeof api.fileTriggers?.simulate, 'function', 'preload must expose fileTriggers.simulate');
    assert.equal(typeof api.fileTriggers?.clearHistory, 'function', 'preload must expose fileTriggers.clearHistory');
    const invalidPreloadFocus = await api.setFocusMode({ mode: 'bogus', untilMs: null });
    assert.equal(invalidPreloadFocus.ok, false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

// ── 2. [P1 #3/#4] Quick-Ask Universal Tab/Playbook & #employee Hash Fix ──────

async function testQuickAskExpandAndEmployeeHash() {
  const rendererIndex = path.join(DESKTOP_ROOT, 'src', 'main', 'quick-ask-ipc.ts');
  const distMain = path.join(DESKTOP_ROOT, 'dist', 'main');
  const ipcSenderGuard = require(path.join(distMain, 'ipc-sender-guard.js'));
  const ipcErrorSanitize = require(path.join(distMain, 'ipc-error-sanitize.js'));
  const localFileReader = require(path.join(distMain, 'workbench-local-file-access-reader.js'));
  const excerptPure = require(path.join(distMain, 'acf-console', 'employee-local-file-excerpt-pure.js'));

  const mainQuickAsk = loadTs('src/main/quick-ask-ipc.ts', {
    electron: {
      app: { getPath: () => os.tmpdir() },
      BrowserWindow: { getAllWindows: () => [] },
      clipboard: { readText: () => '', read: async () => [] },
      ipcMain: { handle: () => undefined, on: () => undefined },
      nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
    },
    './ipc-sender-guard': ipcSenderGuard,
    './ipc-error-sanitize': ipcErrorSanitize,
    './logger': { info: () => undefined, warn: () => undefined, error: () => undefined },
    './index': { windowManager: { focusOrOpenStatus: () => undefined, getStatusWindow: () => null } },
    './window-manager': { resolveRendererIndex: () => rendererIndex },
    './quick-ask-window': {
      getQuickAskWindow: () => null,
      hideQuickAskWindow: () => undefined,
      preloadQuickAskWindow: () => undefined,
      toggleQuickAskPin: () => false,
    },
    './workbench-local-file-access-reader': localFileReader,
    './acf-console/employee-local-file-excerpt-pure': excerptPure,
  });

  const rendererQuickAskApi = loadTs('src/renderer/quick-ask-api.ts', {
    './employee/api': {},
    './employee/employee-local-attachment': { EMPLOYEE_ATTACHMENT_DRAFT_MAX: 4000, appendExcerptToDraft: (d) => ({ draft: d, inserted: false }), attachmentFileName: (x) => String(x) },
    './employee/employee-stream-client': {},
    './employee/employee-stream-merge': {},
    './local-agent/api': {},
    './local-agent/types': { RELAY_MODEL_ID: 'relay' },
  });

  const allTabs = ['status', 'logs', 'history', 'apps', 'console', 'employee', 'workbench', 'config'];
  for (const tab of allTabs) {
    const m = mainQuickAsk.normalizeQuickAskExpandInput({ target: 'local', tab, playbookId: 'morning-oncall' });
    const r = rendererQuickAskApi.normalizeQuickAskExpandPayload({ target: 'local', tab, playbookId: 'morning-oncall' });
    assert.deepEqual(m, { target: 'local', tab, playbookId: 'morning-oncall' });
    assert.deepEqual(r, { target: 'local', tab, playbookId: 'morning-oncall' });
  }

  // Omitted target derived from tab/playbookId
  assert.deepEqual(
    mainQuickAsk.normalizeQuickAskExpandInput({ tab: 'logs', prompt: '查看报错' }),
    { target: 'local', tab: 'logs', prompt: '查看报错' },
  );
  assert.deepEqual(
    mainQuickAsk.normalizeQuickAskExpandInput({ tab: 'employee' }),
    { target: 'employee', tab: 'employee' },
  );
  assert.deepEqual(
    rendererQuickAskApi.normalizeQuickAskExpandPayload({ playbookId: 'pre-release-gate' }),
    { target: 'local', playbookId: 'pre-release-gate' },
  );

  // Reject invalid tabs / playbookIds
  for (const bad of [
    { target: 'local', tab: 'admin' },
    { target: 'local', tab: '../logs' },
    { target: 'local', playbookId: '' },
    { target: 'local', playbookId: '-leading-dash' },
    { target: 'local', playbookId: '../escape' },
    { target: 'local', playbookId: 'a'.repeat(65) },
    { target: 'local', playbookId: 'bad slug' },
    { target: 'local', employeeId: 'emp-1', tab: 'logs' },
    {},
  ]) {
    assert.equal(mainQuickAsk.normalizeQuickAskExpandInput(bad), null, `main should reject ${JSON.stringify(bad)}`);
    assert.equal(rendererQuickAskApi.normalizeQuickAskExpandPayload(bad), null, `renderer should reject ${JSON.stringify(bad)}`);
  }

  // Preload forwards tab + playbookId and rejects bad values
  const invokes = [];
  const api = loadPreloadApi(async (channel, payload) => {
    invokes.push({ channel, payload });
    return { ok: true, data: { delivered: true } };
  });
  const okExpand = await api.quickAsk.expand({ target: 'local', tab: 'logs', playbookId: 'morning-oncall', prompt: 'check' });
  assert.equal(okExpand.ok, true);
  assert.deepEqual(invokes[0], {
    channel: 'acfConsole:quickAskExpand',
    payload: { target: 'local', tab: 'logs', playbookId: 'morning-oncall', prompt: 'check' },
  });
  const badExpand = await api.quickAsk.expand({ target: 'local', tab: 'not-a-tab' });
  assert.equal(badExpand.ok, false);

  // [P1 #4] #employee hash on statusWin MUST be trusted, while non-statusWin popout MUST be excluded!
  const fileUrl = `file://${rendererIndex}`;
  const makeWin = (url) => {
    const sent = [];
    return {
      sent,
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        isLoading: () => false,
        getURL: () => url,
        send: (ch, payload) => sent.push({ ch, payload }),
        once: () => undefined,
      },
    };
  };

  const statusWinAtEmployee = makeWin(`${fileUrl}#employee`);
  const statusWinAtEmployeeQuery = makeWin(`${fileUrl}#employee?sessionId=s1`);
  const popoutEmployeeWin = makeWin(`${fileUrl}#employee?sessionId=s1`);
  const wizardWin = makeWin(`${fileUrl}#wizard`);
  const quickAskWin = makeWin(`${fileUrl}#quick-ask`);
  const evilWin = makeWin('https://evil.example/#employee');

  assert.equal(mainQuickAsk.isMainRendererWindow(statusWinAtEmployee, statusWinAtEmployee), true, 'statusWin on #employee must be trusted');
  assert.equal(mainQuickAsk.isMainRendererWindow(statusWinAtEmployeeQuery, statusWinAtEmployeeQuery), true, 'statusWin on #employee?... must be trusted');
  assert.equal(mainQuickAsk.isMainRendererWindow(popoutEmployeeWin, statusWinAtEmployee), false, 'popout #employee must be excluded');
  assert.equal(mainQuickAsk.isMainRendererWindow(wizardWin, wizardWin), false, '#wizard must stay excluded');
  assert.equal(mainQuickAsk.isMainRendererWindow(quickAskWin, quickAskWin), false, '#quick-ask must stay excluded');
  assert.equal(mainQuickAsk.isMainRendererWindow(evilWin, evilWin), false, 'untrusted origin must stay excluded');

  const payload = { target: 'local', tab: 'logs', playbookId: 'morning-oncall' };
  assert.equal(mainQuickAsk.sendExpandToWindow(statusWinAtEmployee, payload, statusWinAtEmployee), true);
  assert.equal(statusWinAtEmployee.sent.length, 1);
  assert.deepEqual(statusWinAtEmployee.sent[0], { ch: 'quick-ask:expand', payload });

  // Sending to popout #employee does NOT emit event
  mainQuickAsk.sendExpandToWindow(popoutEmployeeWin, payload, statusWinAtEmployee);
  assert.equal(popoutEmployeeWin.sent.length, 0);
}

// ── 3 & 4. [P1 #6 & #7] macOS activate + Safe Visible Dialog Parent ──────────

async function testActivateAndSafeDialogParent() {
  const { selectSafeDialogParentWindow } = require(path.join(DESKTOP_ROOT, 'dist', 'main', 'local-agent', 'ipc.js'));

  const makeWin = ({ visible = true, destroyed = false, url = 'file:///app/index.html#status' } = {}) => ({
    isVisible: () => visible,
    isDestroyed: () => destroyed,
    webContents: { getURL: () => url },
  });

  const mainWin = makeWin({ visible: true, url: 'file:///app/index.html#workbench' });
  const hiddenMain = makeWin({ visible: false, url: 'file:///app/index.html#status' });
  const destroyedMain = makeWin({ visible: true, destroyed: true });
  const hiddenQuickAsk = makeWin({ visible: false, url: 'file:///app/index.html#quick-ask' });
  const visibleQuickAsk = makeWin({ visible: true, url: 'file:///app/index.html#quick-ask' });

  // Focused visible normal window wins
  assert.equal(
    selectSafeDialogParentWindow({ focused: mainWin, all: [hiddenQuickAsk, mainWin], quickAskWindow: hiddenQuickAsk }),
    mainWin,
  );
  // Focused is quickAskWindow -> fall back to visible normal window
  assert.equal(
    selectSafeDialogParentWindow({ focused: visibleQuickAsk, all: [visibleQuickAsk, mainWin], quickAskWindow: visibleQuickAsk }),
    mainWin,
  );
  // Only hidden quickAskWindow + hidden/destroyed normal windows -> null (NEVER quickAskWindow!)
  assert.equal(
    selectSafeDialogParentWindow({ focused: hiddenQuickAsk, all: [hiddenQuickAsk, hiddenMain, destroyedMain], quickAskWindow: hiddenQuickAsk }),
    null,
  );
  // Even without quickAskWindow reference passed, URL #quick-ask is excluded
  assert.equal(
    selectSafeDialogParentWindow({ focused: visibleQuickAsk, all: [visibleQuickAsk] }),
    null,
  );

  // Guard all 4 files have zero remaining BrowserWindow.getAllWindows()[0] lookups
  for (const rel of [
    'src/main/index.ts',
    'src/main/tray.ts',
    'src/main/ipc-handlers.ts',
    'src/main/local-agent/ipc.ts',
  ]) {
    const src = fs.readFileSync(path.join(DESKTOP_ROOT, rel), 'utf8');
    assert.ok(!src.includes('BrowserWindow.getAllWindows()[0]'), `${rel} must not use BrowserWindow.getAllWindows()[0]`);
  }

  // Guard macOS activate wiring in main/index.ts
  const indexSrc = fs.readFileSync(path.join(DESKTOP_ROOT, 'src/main/index.ts'), 'utf8');
  assert.ok(indexSrc.includes("app.on('activate'"), 'index.ts must register app.on("activate")');
  assert.ok(indexSrc.includes('win !== quickAskWin'), 'activate handler must ignore quickAskWindow');
  assert.ok(indexSrc.includes('powerHold.setHold('), 'index.ts must wire powerHold to runningCount');
  assert.ok(indexSrc.includes('powerHold.releaseAll()'), 'index.ts must release powerHold on quit/exit');
}

// ── 5. [P1 #8] Main-Process Focus/DND Mode in Notifier ───────────────────────

async function testNotifierFocusMode() {
  const shown = [];
  class FakeNotification {
    static isSupported() { return true; }
    constructor(opts) {
      this.title = opts.title;
      this.body = opts.body;
    }
    on() {}
    show() { shown.push({ title: this.title, body: this.body }); }
  }

  const distMain = path.join(DESKTOP_ROOT, 'dist', 'main');
  const notifierMod = loadTs('src/main/notifier.ts', {
    electron: {
      Notification: FakeNotification,
      app: { getLocale: () => 'zh-CN' },
    },
    './logger': { info: () => undefined, warn: () => undefined, debug: () => undefined },
    './notifier-rules': require(path.join(distMain, 'notifier-rules.js')),
    './ui-language': require(path.join(distMain, 'ui-language.js')),
    './ui-texts': require(path.join(distMain, 'ui-texts.js')),
    './acf-console/employee-attention': require(path.join(distMain, 'acf-console', 'employee-attention.js')),
  });

  const { Notifier, normalizeNotifierFocusMode, shouldSuppressForFocusMode } = notifierMod;
  const now = Date.now();
  assert.equal(normalizeNotifierFocusMode(null, now), null);
  assert.equal(normalizeNotifierFocusMode({ mode: 'bad', untilMs: null }, now), null);
  assert.equal(normalizeNotifierFocusMode({ mode: 'critical_only', untilMs: 'nope' }, now), null);
  assert.deepEqual(normalizeNotifierFocusMode({ mode: 'critical_only', untilMs: now - 10 }, now), { mode: 'all', untilMs: null });
  assert.deepEqual(normalizeNotifierFocusMode({ mode: 'silent_digest', untilMs: now + 60_000 }, now), { mode: 'silent_digest', untilMs: now + 60_000 });

  assert.deepEqual(shouldSuppressForFocusMode('critical_only', now + 5000, 'normal', now), { suppressed: true, expired: false });
  assert.deepEqual(shouldSuppressForFocusMode('critical_only', now + 5000, 'critical', now), { suppressed: false, expired: false });
  assert.deepEqual(shouldSuppressForFocusMode('silent_digest', now + 5000, 'critical', now), { suppressed: true, expired: false });
  assert.deepEqual(shouldSuppressForFocusMode('silent_digest', now + 5000, 'emergency', now), { suppressed: false, expired: false });
  assert.deepEqual(shouldSuppressForFocusMode('silent_digest', now - 1, 'normal', now), { suppressed: false, expired: true });

  const notifier = new Notifier();
  const changes = [];
  notifier.onFocusModeChanged = (state) => changes.push(state);

  // critical_only suppresses normal (update / local succeeded), allows critical (approval / failed) & emergency (offline)
  notifier.setFocusMode({ mode: 'critical_only', untilMs: Date.now() + 60_000 });
  notifier.notifyUpdate('2.0.0', false);
  notifier.notifyLocalSessionAttention({ sessionId: 's1', status: 'succeeded', title: 'Done', goal: 'g' });
  assert.equal(shown.length, 0, 'normal notifications must be suppressed in critical_only');

  notifier.notifyLocalSessionAttention({ sessionId: 's2', status: 'waiting_approval', title: 'Approve', goal: 'g' });
  assert.equal(shown.length, 1, 'critical waiting_approval must pass in critical_only');

  // silent_digest suppresses normal & critical, allows emergency (executor offline)
  notifier.setFocusMode({ mode: 'silent_digest', untilMs: Date.now() + 60_000 });
  assert.equal(notifier.isSuppressed(), true, 'silent_digest must mark isSuppressed()=true');
  notifier.notifyLocalSessionAttention({ sessionId: 's3', status: 'failed', title: 'Fail', goal: 'g' });
  notifier.notifyEmployeeAttention({ kind: 'approval', key: 'k1', approvalKey: 'a1', sessionId: 'es1', employeeName: 'Alice' });
  assert.equal(shown.length, 1, 'critical notifications must be suppressed in silent_digest');

  notifier.onExecutorStatus('online');
  notifier.onExecutorStatus('offline');
  assert.equal(shown.length, 2, 'emergency executor offline must break through silent_digest');

  // Auto-expiry resets to all and restores normal notifications
  notifier.setFocusMode({ mode: 'silent_digest', untilMs: Date.now() + 30 });
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(notifier.getFocusMode(), { mode: 'all', untilMs: null });
  assert.equal(notifier.isSuppressed(), false);
  notifier.notifyUpdate('2.0.1', false);
  assert.equal(shown.length, 3, 'normal notifications resume after focus window expires');
  assert.ok(changes.some((c) => c.mode === 'all' && c.untilMs === null));
}

// ── 6. [P1 #9] Employee SSE Fatal Auth/403/404 & invalidateSession() ─────────

async function testEmployeeStreamTerminalAndInvalidate() {
  const distMain = path.join(DESKTOP_ROOT, 'dist', 'main');
  const streamMod = require(path.join(distMain, 'acf-console', 'employee-stream.js'));
  const authMod = require(path.join(distMain, 'acf-console', 'auth.js'));
  const depsMod = require(path.join(distMain, 'acf-console', 'deps.js'));

  const SESSION = '11111111-2222-4333-8444-555555555555';
  const BASE = 'https://admin.example.com';

  const flush = async () => {
    for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
  };
  const makeClock = () => {
    let now = 0;
    let nextId = 1;
    let entries = [];
    return {
      now: () => now,
      random: () => 0.5,
      setTimeout: (fn, ms) => {
        const id = nextId++;
        entries.push({ id, at: now + Math.max(0, ms), fn });
        return id;
      },
      clearTimeout: (handle) => {
        entries = entries.filter((e) => e.id !== handle);
      },
      advance: (ms) => {
        now += ms;
        for (;;) {
          const due = entries.filter((e) => e.at <= now).sort((a, b) => a.at - b.at)[0];
          if (!due) break;
          entries = entries.filter((e) => e.id !== due.id);
          due.fn();
        }
      },
      pending: () => entries.length,
    };
  };

  // Case A: missing token -> immediate terminal error, zero fetch, zero timers
  {
    const clock = makeClock();
    const frames = [];
    let fetchCalls = 0;
    const sub = streamMod.subscribeEmployeeSession(
      SESSION,
      {
        baseUrl: BASE,
        getAccessToken: () => '',
        fetchImpl: async () => { fetchCalls += 1; throw new Error('must not fetch'); },
        timers: clock,
      },
      (f) => frames.push(f),
    );
    await flush();
    assert.equal(fetchCalls, 0);
    assert.equal(sub.isActive(), false);
    assert.equal(clock.pending(), 0, 'zero retry timer on !token');
    assert.ok(frames.some((f) => f.kind === 'error'));
    assert.ok(!frames.some((f) => f.kind === 'connection' && f.state === 'reconnecting'));
  }

  // Case B: unrecoverable 401, 403, 404 on ticket endpoint -> terminal, zero retry
  for (const status of [401, 403, 404]) {
    const clock = makeClock();
    const frames = [];
    let calls = 0;
    const sub = streamMod.subscribeEmployeeSession(
      SESSION,
      {
        baseUrl: BASE,
        getAccessToken: () => 'tok',
        onUnauthorized: async () => null,
        fetchImpl: async () => {
          calls += 1;
          return new Response(JSON.stringify({ code: status, message: `http ${status}`, data: null }), {
            status,
            headers: { 'content-type': 'application/json' },
          });
        },
        timers: clock,
      },
      (f) => frames.push(f),
    );
    await flush();
    assert.equal(calls, 1, `status ${status} on ticket must not retry`);
    assert.equal(sub.isActive(), false, `status ${status} must stop subscription`);
    assert.equal(clock.pending(), 0, `status ${status} must schedule 0 retry timers`);
    assert.ok(frames.some((f) => f.kind === 'error'));
    clock.advance(60_000);
    await flush();
    assert.equal(calls, 1, `status ${status} still 1 call after 60s`);
  }

  // Case C: 401 / 403 / 404 on /stream endpoint -> terminal, zero retry
  for (const status of [401, 403, 404]) {
    const clock = makeClock();
    const frames = [];
    let streamCalls = 0;
    const sub = streamMod.subscribeEmployeeSession(
      SESSION,
      {
        baseUrl: BASE,
        getAccessToken: () => 'tok',
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.includes('/sse-ticket')) {
            return new Response(JSON.stringify({ code: 201, data: { ticket: 't1' } }), { status: 201 });
          }
          streamCalls += 1;
          return new Response('denied', { status });
        },
        timers: clock,
      },
      (f) => frames.push(f),
    );
    await flush();
    assert.equal(streamCalls, 1, `stream ${status} must not retry`);
    assert.equal(sub.isActive(), false);
    assert.equal(clock.pending(), 0);
    assert.ok(frames.some((f) => f.kind === 'error'));
    clock.advance(60_000);
    await flush();
    assert.equal(streamCalls, 1);
  }

  // Case D: auth.invalidateSession() stops active registered employee streams cleanly
  let cleared = 0;
  let storedSession = {
    accessEnc: 'plain:tok',
    refreshEnc: 'plain:ref',
    user: { id: '1', username: 'u', role: 'user' },
    expiresAt: Date.now() + 60_000,
  };
  depsMod.setAcfConsoleStore({
    getAdminApiUrl: () => BASE,
    getAcfConsoleSession: () => storedSession,
    setAcfConsoleSession: (s) => { storedSession = s; },
    clearAcfConsoleSession: () => { storedSession = null; cleared += 1; },
  });
  // Install a controlled global fetch that hangs open so stream stays active until invalidated
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/sse-ticket')) {
      return new Response(JSON.stringify({ code: 201, data: { ticket: 't-live' } }), { status: 201 });
    }
    const body = new ReadableStream({
      start(controller) {
        init?.signal?.addEventListener('abort', () => {
          try { controller.error(new Error('aborted')); } catch { /* ignore */ }
        });
      },
    });
    return new Response(body, { status: 200 });
  };
  try {
    let stopAllNotified = 0;
    const unsub = streamMod.onAllEmployeeStreamsStopped(() => { stopAllNotified += 1; });
    try {
      const started = streamMod.startEmployeeStreamSubscription(SESSION, 0, () => undefined);
      assert.equal(started.ok, true);
      assert.equal(streamMod.activeEmployeeStreamCount(), 1);
      authMod.invalidateSession();
      assert.equal(cleared, 1);
      assert.equal(streamMod.activeEmployeeStreamCount(), 0, 'invalidateSession must stop all active streams');
      assert.equal(stopAllNotified, 1, 'invalidateSession must notify stopAll listeners');
    } finally {
      unsub();
      streamMod.stopAllEmployeeStreamSubscriptions();
    }
  } finally {
    globalThis.fetch = origFetch;
  }
}

// ── 7. [Upgrade R9 #8] Ref-Counted OS Power-Hold ─────────────────────────────

async function testPowerHoldManager() {
  const { PowerHoldManager } = require(path.join(DESKTOP_ROOT, 'dist', 'main', 'power-hold.js'));
  const events = [];
  const activeIds = new Set();
  let nextId = 10;
  const blocker = {
    start(type) {
      const id = nextId++;
      activeIds.add(id);
      events.push(['start', type, id]);
      return id;
    },
    stop(id) {
      activeIds.delete(id);
      events.push(['stop', id]);
    },
    isStarted(id) {
      return activeIds.has(id);
    },
  };

  const hold = new PowerHoldManager({ blocker });
  assert.equal(hold.isHolding(), false);
  assert.equal(hold.getRefCount(), 0);

  // Ref-counted acquire + idempotent disposer
  const r1 = hold.acquire('job-a');
  const r2 = hold.acquire('job-b');
  assert.equal(hold.getRefCount(), 2);
  assert.equal(hold.isHolding(), true);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], ['start', 'prevent-app-suspension', 10]);

  r1();
  r1(); // idempotent double release must NOT decrement twice!
  assert.equal(hold.getRefCount(), 1);
  assert.equal(hold.isHolding(), true);
  assert.equal(events.length, 1);

  r2();
  assert.equal(hold.getRefCount(), 0);
  assert.equal(hold.isHolding(), false);
  assert.deepEqual(events[1], ['stop', 10]);

  // Named boolean hold (executor-running-tasks)
  hold.setHold('executor-running-tasks', true);
  hold.setHold('executor-running-tasks', true); // idempotent
  assert.equal(hold.getRefCount(), 1);
  assert.equal(hold.isHolding(), true);
  assert.equal(events.length, 3);

  hold.setHold('executor-running-tasks', false);
  hold.setHold('executor-running-tasks', false);
  assert.equal(hold.getRefCount(), 0);
  assert.equal(hold.isHolding(), false);
  assert.deepEqual(events[3], ['stop', 11]);

  // releaseAll() auto-releases multiple holds idempotently
  hold.acquire('x');
  hold.setHold('y', true);
  assert.equal(hold.getRefCount(), 2);
  hold.releaseAll();
  hold.releaseAll();
  assert.equal(hold.getRefCount(), 0);
  assert.equal(hold.isHolding(), false);
  assert.equal(activeIds.size, 0);

  // Fail-safe when underlying blocker throws
  const broken = new PowerHoldManager({
    blocker: {
      start() { throw new Error('os denied'); },
      stop() { throw new Error('stop boom'); },
      isStarted() { throw new Error('check boom'); },
    },
  });
  const rel = broken.acquire('safe');
  assert.equal(broken.isHolding(), false);
  rel();
  broken.releaseAll();

  // Regression [Wave 55 Audit P1 #1]: refreshRunningCount() must check executorProcess.isRunning()
  // so stale running meta files NEVER re-acquire powerHold after executor stops; and quitGuard /
  // fileWatchTriggerManager are properly wired in src/main/index.ts.
  const mainIndexSrc = fs.readFileSync(path.join(DESKTOP_ROOT, 'src', 'main', 'index.ts'), 'utf8');
  const refreshStart = mainIndexSrc.indexOf('function refreshRunningCount()');
  const refreshEnd = mainIndexSrc.indexOf('export const historyWatcher', refreshStart);
  assert.ok(refreshStart >= 0 && refreshEnd > refreshStart, 'refreshRunningCount block must exist');
  const refreshBlock = mainIndexSrc.slice(refreshStart, refreshEnd);
  assert.ok(
    refreshBlock.includes('if (!executorProcess.isRunning())'),
    'refreshRunningCount must gate on executorProcess.isRunning()',
  );
  assert.ok(
    refreshBlock.includes('trayManager.setRunningCount(0)')
      && refreshBlock.includes("powerHold.setHold('executor-running-tasks', false)")
      && refreshBlock.includes('quitGuard.notifyWorkDrained()'),
    'stopped executor branch must reset running count, release powerHold, and notify quitGuard',
  );
  assert.ok(
    mainIndexSrc.includes('quitGuard.handleBeforeQuit(e)')
      && mainIndexSrc.includes('fileWatchTriggerManager.disposeAll()')
      && mainIndexSrc.includes('quitGuard.markConfirmed()'),
    'src/main/index.ts must wire quitGuard & fileWatchTriggerManager lifecycle',
  );
  const overlaysSrc = fs.readFileSync(
    path.join(DESKTOP_ROOT, 'src', 'renderer', 'components', 'shell', 'DesktopWorkstationOverlays.tsx'),
    'utf8',
  );
  assert.ok(
    overlaysSrc.includes('electronApi?.getFocusMode') && overlaysSrc.includes('onFocusModeChanged'),
    'DesktopWorkstationOverlays must hydrate focus mode from main first and subscribe to tray pushes',
  );
}

// ── 8. [Upgrade R9 #4] Richer System Tray Quick-Actions ──────────────────────

async function testTrayQuickActions() {
  const menuBuilds = [];
  const tooltips = [];
  class FakeTray {
    setContextMenu(menu) { menuBuilds.push(menu); }
    setToolTip(tip) { tooltips.push(tip); }
    setImage() {}
    on() {}
    isDestroyed() { return false; }
  }

  const distMain = path.join(DESKTOP_ROOT, 'dist', 'main');
  const trayMod = loadTs('src/main/tray.ts', {
    electron: {
      Tray: FakeTray,
      Menu: { buildFromTemplate: (tpl) => tpl },
      nativeImage: { createFromPath: () => ({ isEmpty: () => false }), createEmpty: () => ({}) },
      app: { isPackaged: false, getAppPath: () => DESKTOP_ROOT, getLocale: () => 'zh-CN', quit: () => undefined },
      BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
      dialog: { showMessageBox: async () => ({ response: 0 }) },
    },
    './executor-process': {},
    './agent-status-view': require(path.join(distMain, 'agent-status-view.js')),
    './tray-texts': require(path.join(distMain, 'tray-texts.js')),
    './tray-employee': require(path.join(distMain, 'tray-employee.js')),
    './tray-stop-gate': require(path.join(distMain, 'tray-stop-gate.js')),
    './tray-autolaunch': require(path.join(distMain, 'tray-autolaunch.js')),
    './workbench-window': { getWorkbenchWindow: () => null },
    './close-tip-texts': require(path.join(distMain, 'close-tip-texts.js')),
    './logger': { info: () => undefined, warn: () => undefined },
  });

  const tray = new trayMod.TrayManager();
  let quickAskClicks = 0;
  const focusToggles = [];
  tray.onOpenQuickAsk = () => { quickAskClicks += 1; };
  tray.onToggleFocusMode = (enableDnd) => {
    focusToggles.push(enableDnd);
    tray.setFocusMode(
      enableDnd
        ? { mode: 'silent_digest', untilMs: Date.now() + 30 * 60 * 1000 }
        : { mode: 'all', untilMs: null },
    );
  };
  tray.init();

  const initialBuilds = menuBuilds.length;
  const latestMenu = () => menuBuilds[menuBuilds.length - 1];
  const quickAskItem = latestMenu().find((i) => i.label === '快捷提问...');
  assert.ok(quickAskItem, 'tray menu must include Quick-Ask item');
  quickAskItem.click();
  assert.equal(quickAskClicks, 1);

  const focusItemOff = latestMenu().find((i) => i.label === '勿扰模式（30 分钟）');
  assert.ok(focusItemOff, 'tray menu must include Focus Mode (DND 30m) checkbox');
  assert.equal(focusItemOff.type, 'checkbox');
  assert.equal(focusItemOff.checked, false);

  // Toggle ON -> 1 menu rebuild
  focusItemOff.click();
  assert.deepEqual(focusToggles, [true]);
  assert.equal(menuBuilds.length, initialBuilds + 1);
  const focusItemOn = latestMenu().find((i) => i.label === '勿扰模式：已开启（点击关闭）');
  assert.ok(focusItemOn && focusItemOn.checked === true);
  assert.ok(tooltips[tooltips.length - 1].includes('勿扰中'));

  // Same-mode setFocusMode with different untilMs -> ZERO rebuild (signature diff!)
  tray.setFocusMode({ mode: 'silent_digest', untilMs: Date.now() + 123_456 });
  assert.equal(menuBuilds.length, initialBuilds + 1, 'same focus mode must not flicker/rebuild tray menu');

  // Toggle OFF -> 1 menu rebuild
  focusItemOn.click();
  assert.deepEqual(focusToggles, [true, false]);
  assert.equal(menuBuilds.length, initialBuilds + 2);
  assert.equal(tray.getFocusMode().mode, 'all');
}

// ── 9. [Upgrade R14 #3] Audited Git Hunk Actions ─────────────────────────────

async function testGitHunkActions() {
  const distMain = path.join(DESKTOP_ROOT, 'dist', 'main');
  const {
    GitWriteError,
    GIT_HUNK_PATCH_MAX_BYTES,
    gitWriteFromIpc,
    parseGitWriteRequest,
    validateGitHunkPatch,
  } = require(path.join(distMain, 'local-agent', 'git-write.js'));
  const { resolveIpcWorkspaceRoot } = require(path.join(distMain, 'local-agent', 'ipc.js'));
  const { LocalSessionStore } = require(path.join(distMain, 'local-agent', 'session-store.js'));
  const { LocalWorkbenchService } = require(path.join(distMain, 'local-agent', 'service.js'));

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-git-hunk-'));
  try {
    const repo = path.join(base, 'repo');
    const outside = path.join(base, 'outside');
    const storeDir = path.join(base, 'store');
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });

    const git = (args) => execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const originalLines = [
      'line-01', 'line-02', 'line-03', 'line-04', 'line-05',
      'line-06', 'line-07', 'line-08', 'line-09', 'line-10',
      'line-11', 'line-12', 'line-13', 'line-14', 'line-15',
    ];
    fs.writeFileSync(path.join(repo, 'alpha.txt'), `${originalLines.join('\n')}\n`, 'utf8');
    fs.writeFileSync(path.join(repo, 'beta.txt'), 'beta-1\n', 'utf8');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside\n', 'utf8');

    git(['init', '-q']);
    git(['config', 'user.name', 'Hunk Selftest']);
    git(['config', 'user.email', 'hunk@example.invalid']);
    git(['config', 'commit.gpgsign', 'false']);
    git(['add', '--', 'alpha.txt', 'beta.txt']);
    git(['commit', '-q', '-m', 'init']);
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(repo, 'link.txt'), 'file');

    // Modify two separated lines -> two independent hunks
    const modifiedLines = [...originalLines];
    modifiedLines[1] = 'line-02-edited';
    modifiedLines[13] = 'line-14-edited';
    fs.writeFileSync(path.join(repo, 'alpha.txt'), `${modifiedLines.join('\n')}\n`, 'utf8');

    const hunk1Patch = [
      '--- a/alpha.txt',
      '+++ b/alpha.txt',
      '@@ -2,1 +2,1 @@',
      '-line-02',
      '+line-02-edited',
      '',
    ].join('\n');

    const hunk2Patch = [
      '--- a/alpha.txt',
      '+++ b/alpha.txt',
      '@@ -14,1 +14,1 @@',
      '-line-14',
      '+line-14-edited',
      '',
    ].join('\n');

    const store = new LocalSessionStore(storeDir);
    const sessionId = 'hunk-session-1';
    const now = new Date().toISOString();
    await store.save({
      id: sessionId,
      title: 'Hunk test',
      goal: 'hunk',
      workspaceRoot: repo,
      status: 'idle',
      createdAt: now,
      updatedAt: now,
      model: 'test',
      steps: [],
      approvals: [],
    });
    const service = new LocalWorkbenchService({
      store,
      configStore: { get: () => undefined },
      approvalRequired: false,
    });
    const deps = {
      resolveWorkspaceRoot: (sid) => resolveIpcWorkspaceRoot(
        { sessionId: sid },
        { getSession: (id) => service.getSession(id), getTrustedSessionRoots: () => [repo] },
      ),
      recordAudit: (sid, audit) => service.recordGitWriteAudit(sid, audit),
      isWriteEnabled: () => true,
      log: () => undefined,
    };

    // 1) stageHunk on hunk 1 only
    const stageRes = await gitWriteFromIpc(
      { sessionId, action: 'stageHunk', path: 'alpha.txt', patch: hunk1Patch },
      deps,
    );
    assert.equal(stageRes.action, 'stageHunk');
    assert.deepEqual(stageRes.paths, ['alpha.txt']);
    assert.equal(stageRes.auditOk, true, 'stageHunk must record real audit step');
    assert.ok(stageRes.auditStepId.length > 0);

    const stagedDiff = git(['diff', '--cached', '--', 'alpha.txt']);
    assert.ok(stagedDiff.includes('+line-02-edited'), 'hunk 1 must be staged');
    assert.ok(!stagedDiff.includes('+line-14-edited'), 'hunk 2 must NOT be staged');
    const unstagedDiff = git(['diff', '--', 'alpha.txt']);
    assert.ok(unstagedDiff.includes('+line-14-edited'), 'hunk 2 remains unstaged');

    // 2) unstageHunk on hunk 1
    const unstageRes = await gitWriteFromIpc(
      { sessionId, action: 'unstageHunk', path: 'alpha.txt', patch: hunk1Patch },
      deps,
    );
    assert.equal(unstageRes.action, 'unstageHunk');
    assert.equal(unstageRes.auditOk, true, 'unstageHunk must record real audit step');
    assert.equal(git(['diff', '--cached', '--', 'alpha.txt']).trim(), '', 'index must be clean after unstageHunk');
    const afterUnstageWork = fs.readFileSync(path.join(repo, 'alpha.txt'), 'utf8');
    assert.ok(afterUnstageWork.includes('line-02-edited') && afterUnstageWork.includes('line-14-edited'), 'working tree untouched by unstageHunk');

    // 3) revertHunk on hunk 2 only
    const revertRes = await gitWriteFromIpc(
      { sessionId, action: 'revertHunk', path: 'alpha.txt', patch: hunk2Patch },
      deps,
    );
    assert.equal(revertRes.action, 'revertHunk');
    assert.equal(revertRes.auditOk, true, 'revertHunk must record real audit step');
    const afterRevertWork = fs.readFileSync(path.join(repo, 'alpha.txt'), 'utf8');
    assert.ok(afterRevertWork.includes('line-02-edited'), 'hunk 1 must remain intact');
    assert.ok(afterRevertWork.includes('line-14\n') && !afterRevertWork.includes('line-14-edited'), 'hunk 2 must be reverted');

    const persistedSession = await service.getSession(sessionId);
    assert.equal(persistedSession.steps.length, 3, 'all 3 hunk actions must persist audit steps');
    assert.deepEqual(
      persistedSession.steps.map((s) => JSON.parse(s.detail).action),
      ['stageHunk', 'unstageHunk', 'revertHunk'],
    );

    // 4) Security rejections
    // >64 KB cap
    const bigLine = 'x'.repeat(GIT_HUNK_PATCH_MAX_BYTES + 100);
    assert.throws(
      () => validateGitHunkPatch(`--- a/alpha.txt\n+++ b/alpha.txt\n@@ -1,1 +1,1 @@\n-line-01\n+${bigLine}\n`, 'alpha.txt'),
      GitWriteError,
    );
    // Multi-file patch smuggling
    const multiFilePatch = `${hunk1Patch}--- a/beta.txt\n+++ b/beta.txt\n@@ -1,1 +1,1 @@\n-beta-1\n+pwned\n`;
    assert.throws(() => validateGitHunkPatch(multiFilePatch, 'alpha.txt'), GitWriteError);
    // Header mismatch
    assert.throws(() => validateGitHunkPatch(hunk1Patch, 'beta.txt'), GitWriteError);
    // Symlink / mode header smuggling
    const modeSmuggle = 'diff --git a/alpha.txt b/alpha.txt\nnew file mode 120000\n--- a/alpha.txt\n+++ b/alpha.txt\n@@ -1,1 +1,1 @@\n-a\n+b\n';
    assert.throws(() => validateGitHunkPatch(modeSmuggle, 'alpha.txt'), GitWriteError);
    // Extra field / self-reported workspaceRoot
    assert.throws(
      () => parseGitWriteRequest({ sessionId, action: 'stageHunk', path: 'alpha.txt', patch: hunk1Patch, workspaceRoot: repo }),
      GitWriteError,
    );
    // Symlink file on disk rejected by containment
    await assert.rejects(
      () => gitWriteFromIpc({
        sessionId,
        action: 'stageHunk',
        path: 'link.txt',
        patch: '--- a/link.txt\n+++ b/link.txt\n@@ -1,1 +1,1 @@\n-outside\n+pwn\n',
      }, deps),
      GitWriteError,
    );
    // isWriteEnabled() === false gate -> zero side effects
    for (const action of ['stageHunk', 'unstageHunk', 'revertHunk']) {
      await assert.rejects(
        () => gitWriteFromIpc(
          { sessionId, action, path: 'alpha.txt', patch: hunk1Patch },
          { ...deps, isWriteEnabled: () => false },
        ),
        (err) => err instanceof GitWriteError && err.message === 'Git 写操作已在设置中关闭',
      );
    }

    // 5) Preload gitWrite accepts valid hunk & rejects >64KB / extra key
    const invokes = [];
    const api = loadPreloadApi(async (channel, payload) => {
      invokes.push({ channel, payload });
      return {
        ok: true,
        data: { action: payload.action, paths: [payload.path], summary: 'ok', auditStepId: 'st1', auditOk: true },
      };
    });
    const bridgeOk = await api.gitWrite({ sessionId, action: 'stageHunk', path: 'alpha.txt', patch: hunk1Patch });
    assert.equal(bridgeOk.ok, true);
    assert.equal(invokes[0].channel, 'localAgent:gitWrite');
    assert.equal(invokes[0].payload.action, 'stageHunk');

    const bridgeTooBig = await api.gitWrite({ sessionId, action: 'stageHunk', path: 'alpha.txt', patch: bigLine });
    assert.equal(bridgeTooBig.ok, false);
    const bridgeExtra = await api.gitWrite({ sessionId, action: 'stageHunk', path: 'alpha.txt', patch: hunk1Patch, extra: 1 });
    assert.equal(bridgeExtra.ok, false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

async function main() {
  console.log('desktop-main-upgrades selftest');
  await check('1. [P0 #2] log:read-file IPC + preload readLogFile', testLogReadFile);
  await check('2. [P1 #3/#4] Quick-Ask tab/playbookId + statusWin #employee fix', testQuickAskExpandAndEmployeeHash);
  await check('3-4. [P1 #6/#7] macOS activate + safe visible dialog parent', testActivateAndSafeDialogParent);
  await check('5. [P1 #8] Notifier focus/DND mode + auto-expiry', testNotifierFocusMode);
  await check('6. [P1 #9] Employee SSE terminal auth/403/404 + invalidateSession()', testEmployeeStreamTerminalAndInvalidate);
  await check('7. [Upgrade R9 #8] PowerHoldManager ref-counted powerSaveBlocker', testPowerHoldManager);
  await check('8. [Upgrade R9 #4] TrayManager Quick-Ask + Focus Mode (zero-flicker)', testTrayQuickActions);
  await check('9. [Upgrade R14 #3] Audited Git Hunk stageHunk/unstageHunk/revertHunk', testGitHunkActions);
  console.log(`\ndesktop-main-upgrades selftest: ${passed}/8 suites passed`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
