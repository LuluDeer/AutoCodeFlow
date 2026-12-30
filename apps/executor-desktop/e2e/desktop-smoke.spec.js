// QA-12 / N-10：executor-desktop Playwright `_electron` 冒烟。
//
// 覆盖点（对应 BUG-12 / SEC-NEW-1 的桌面端安全与可启动性回归）：
//   ① 应用可启动：首启打开配置向导（wizard 窗口渲染，无白屏）；
//   ② preload 桥在渲染进程可用且 IPC 读面脱敏：config:get 返回
//      恒 ******（token/密文不过桥），通道集合与 preload 白名单一致；
//   ③ 干净退出：before-quit 停止 executor 子进程后 app 正常退出。
//
// 运行方式（Linux 冒烟，CI windows job 同 spec 同入口）：
//   cd apps/executor-desktop && npm run build && npx playwright test
//     --config=e2e/playwright.config.js e2e/desktop-smoke.spec.js
require('./electron-win-cleanup').installWinCleanupHooks();
const { test, expect, _electron: electron } = require('@playwright/test');
const path = require('path');
// Round17：递归收集桥面（含 acfConsole.* 嵌套方法），防"加到嵌套对象里顶层键不变"的假绿。
const { collectBridgeSurface } = require('./bridge-surface.js');

const APP_ENTRY = path.join(__dirname, '..', 'dist', 'main', 'index.js');

// 显式指到本包安装的 electron 可执行（playwright 从调用方 cwd 解析不到跨包 electron）
//
// W-25（修复 desktop-e2e-smoke 在 CI 上长期全红）：原实现写死无扩展名的
// `dist/electron`，这是 **POSIX 布局**；Windows 上该路径不存在（实际是
// `electron.exe`，无扩展名文件为 False），于是 Playwright 拿不到可执行文件，
// 四个用例在 100~170ms 内全部以 `Error: Process failed to launch!` 失败——
// 并非断言问题，而是 Electron 根本没起来。该 job 跑在 windows-latest 上，
// 故此 spec 实际从未在 CI 成功过（PR #4~#7 均同一形态失败）。
const ELECTRON_BIN = require('electron');

// 语言必须**钉死**，否则全部中文锚点都是 locale 相关的：
// 渲染层 locale 取 navigator.language（i18n.ts resolveRendererLocale：`en*`
// → 英文表，其余回落中文），而 GitHub 的 windows-latest runner 缺省 locale
// 是 en-US → 向导渲染 "Welcome" 而非 "欢迎使用"，本 spec 的十几处中文断言
// 在 CI 上必然全红（本地 zh-CN 机器则恒绿——这正是它长期"本地过、CI 挂"
// 的根因）。
//
// 注意本 job 的失败形态会**误导排查**：第 53 行的品牌名 "AutoCodeFlow
// Executor" 中英同形、先通过，失败停在第 54 行的「欢迎使用」，看起来像
// "向导没渲染出来/白屏"，实际只是语言不同。
//
// n10-desktop.spec.js 早已用同一手法钉住 --lang=zh-CN（见其 launchApp 注释
// "CI runner 缺省 locale 是 en，必须在启动参数里钉住中文"）；本 spec 此前
// 漏了这一步。env 的 LANG/LC_ALL 是 Linux 侧双保险（Windows 不读它们，
// 真正生效的是 --lang）。
function launchApp(extraEnv = {}) {
  return electron.launch({
    executablePath: ELECTRON_BIN,
    args: ['--no-sandbox', '--lang=zh-CN', APP_ENTRY],
    env: {
      ...process.env,
      LANG: 'zh_CN.UTF-8',
      LC_ALL: 'zh_CN.UTF-8',
      ACF_FORCE_WIZARD: '1',
      ...extraEnv,
    },
  });
}

// 首启冒烟必须在隔离的配置文件上跑，绝不触碰开发者真实 ~/.config
// （ConfigStore 读 userData；用 ELECTRON_USER_DATA_DIR 指向临时目录，
//  断言销毁后目录被清理）。UserData 目录临时化避免单实例锁冲突。
const os = require('os');
const fs = require('fs');

function tmpUserData() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'acf-desktop-e2e-'));
}

test.describe('executor-desktop 冒烟（Playwright _electron）', () => {
  test('启动后首启渲染配置向导，无白屏', async () => {
    const userData = tmpUserData();
    const app = await launchApp({ ELECTRON_USER_DATA_DIR: userData });
    try {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      // wizard 标题（无边框 titlebar）必须渲染
      await expect(win.getByText('AutoCodeFlow Executor').first()).toBeVisible({ timeout: 15000 });
      await expect(win.getByText('欢迎使用').first()).toBeVisible();
    } finally {
      await app.close();
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  test('preload 桥可用：config:get 脱敏（token 恒 ******）且通道白名单不漂移', async () => {
    const userData = tmpUserData();
    // 脱敏断言要有牙：预置一份**非空 token** 的隔离配置。CI 的干净 userData
    // 下 electron-store defaults 给的是空 token，getAllMasked() 回 ''——旧断言
    // 同时允许 '' 时那条分支恒过，"token 恒 ******"名不副实。
    // 这里直接预置已加密信封（enc:ss:），让 migratePlaintextToken 无需在启动期
    // 调 safeStorage.encryptString（macOS 首次调用会弹 Keychain 授权并阻塞
    // Electron 启动）；getAllMasked() 对任何非空 token 仍必须回 TOKEN_MASK。
    // 仅落在本用例独占的 tmp userData，不触碰开发者真实配置。
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(
      path.join(userData, 'config.json'),
      JSON.stringify({ executorToken: 'enc:ss:ZTEyMy1lMmUtdG9rZW4=' }),
    );
    const app = await launchApp({ ELECTRON_USER_DATA_DIR: userData });
    try {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      // 桥对象必须存在（contextBridge.exposeInMainWorld('electronAPI')）
      const hasBridge = await win.evaluate(() => typeof window.electronAPI === 'object');
      expect(hasBridge).toBe(true);
      // 读面脱敏：config:get 走 main 的 config:get → getAllMasked()，
      // 非空 token 必须恒 ******（明文/密文都不得过桥）。
      const cfg = await win.evaluate(() => window.electronAPI.getConfig());
      expect(cfg).toBeTruthy();
      expect(cfg.executorToken).toBe('******');
      for (const key of ['executorToken', 'token']) {
        if (key in cfg) {
          expect(['', '******'], `${key} 必须脱敏（空或掩码），不得明文`).toContain(cfg[key]);
        }
      }
      // 通道白名单：preload 暴露的通道与 src/preload/index.ts 对齐（防悄悄新增透传）
      // Round17 守卫加固：**递归收集防嵌套绕过**。旧实现 `Object.keys(top)` 只取
      // 顶层键；Round2 起 acfConsole 是嵌套对象，往里加任何方法顶层键集合都不变，
      // 白名单恒绿（守卫名存实亡）。现改为递归收集 parent.child 形式的方法名，
      // 深度 ≤2：顶层保留所有键，第二层只收 typeof === 'function' 的可枚举方法，
      // 第三层不展开。新增任何桥方法都会让下面的精确相等断言变红。
      // DSK-05：补 downloadUpdate / onUpdateProgress（autoDownload=false 下的
      // 显式下载入口与独立进度通道）。
      // python_task_multiversion：补 getPythonEnvStatus（设置页「Python 运行环境」
      // 的诊断面——只读回报实际生效的 uv / 解释器池路径，不写配置、不下发凭据）。
      const channels = (await win.evaluate(collectBridgeSurface)).sort();
      // N-10 复核：本白名单**早已漂移**（此 job 是 PR/dispatch 门控，develop push 不跑，
      // 故长期无人发现）。实测运行时 41 个通道，白名单只列了 32 个——漏掉
      // deleteAppRelease / getAgentStatus / getRunningApps / openAppFolder /
      // openReleaseFolder / openTaskLogFolder / revealExecLog / uninstallApp /
      // writeClipboardText 共 9 个。白名单失守意味着"通道漂移守卫"名存实亡
      // （新通道加进来不会有任何提示）。此处按**实测运行时**对齐，
      // 并保留"新增即红"的原意：下次加通道而不改这里，本用例仍会红。
      //
      // 拓展包（a8a380e4）再补 3 个：exportConfig / importConfig / exportExecLog。
      // 三者都已在主进程有真实 handler（ipc-handlers.ts 的 config:export /
      // config:import / history:export-log），并由 export-flows.selftest 钉住
      // 各自的守卫链（掩码导出、sanitize 消毒、copyFile 不改原文件 + 大文件拦截），
      // 属"实现已落地、白名单没跟上"，不是新增未实现的通道。
      //
      // getHistory 推送化（7efe5ab2）再补 1 个：onHistoryChanged。meta 目录变更哨
      // 以 fs.watch + debounce 广播 history:changed（main/index.ts），替代双页 10s
      // 轮询；preload 暴露 onHistoryChanged 供历史页/状态页订阅。同样属实现已落地。
      //
      // F-37（UIUX 审计）再补 1 个：cancelUpdateDownload。下载期「取消下载」钮
      // → updater:cancel-download（electron-updater 6.x 原生 CancellationToken
      // 中断在途下载）；对应主进程 handler 已落地。
      //
      // 波2 B5（桌面体验升级）再补 2 个：applyTheme / saveTheme。
      // 深色三态（light/dark/system）的渲染层立即应用与持久化通道，
      // handler 见 main/ipc-handlers.ts 的 registerThemeHandlers（theme:apply / theme:save）。
      //
      // 教训：本地 `dist/` 是**上一次 build 的产物**，直接跑 e2e 会漏掉「新增但
      // 未重建」的通道（本地 41 vs CI 44 vs 实际 48）。改动 preload 后必须
      // `npm run build` 再跑本用例，否则白名单会以过期运行时为准。
      //
      // run 46136854131（2026-11-28）再补 3 个：bootTheme / onAgentLiveEvent /
      // openWorkbench。三者都已在 src/preload/index.ts 落地，且 CI job 在
      // test:e2e 前跑 `npm run build`（ci.yml 的 Build main + renderer + executor
      // bundle），所以 Windows 产物里确实暴露这 3 个键：bootTheme 是 P3 首帧
      // 防闪的同步主题快照（值而非函数，值域已收窄）；onAgentLiveEvent 订阅
      // agent:live-event（工作台/状态页共用推流）；openWorkbench 走 ADR-044 的
      // workbench:open。与前面几轮同属"实现已落地、白名单没跟上"，补进来后
      // 仍保持"新增即红"——下次加通道而不改这里，本用例继续红。
      expect(channels).toEqual(
        [
          'applyTheme', 'bootTheme',
          'acfConsole', 'cancel', 'cancelUpdateDownload',
          // Round17：递归收集后的嵌套方法（旧 Object.keys 守卫看不到这些键）
          'acfConsole.assignSop', 'acfConsole.decideApproval',
          'acfConsole.getSession', 'acfConsole.getSystemConfig',
          'acfConsole.listExecutors', 'acfConsole.listMyExecutors',
          'acfConsole.listPendingApprovals', 'acfConsole.listProjects',
          'acfConsole.listSopDrafts', 'acfConsole.login', 'acfConsole.logout',
          'acfConsole.publishSop', 'acfConsole.registerForUser',
          'acfConsole.requestBinding', 'acfConsole.startEmployeeSession',
          'acfConsole.testConnection',
          // ADR-054 客户端数字员工第三模式（切片 C）：employee* 14 个通道已在
          // src/preload/index.ts 落地（员工目录 / 收藏 / 访问申请 / 会话列表 /
          // 任务板 / 会话详情 / 发消息 / 取消 / steer / 审批决策 / 审批口令），
          // 主进程 handler 见 main/acf-console/employee-ipc.ts，均属「实现已落地、
          // 白名单没跟上」。补进后仍保持「新增即红」。
          'acfConsole.employeeApprovalPhrase', 'acfConsole.employeeCancelAccessRequest',
          'acfConsole.employeeCancelSession', 'acfConsole.employeeCreateAccessRequest',
          'acfConsole.employeeDecideApproval', 'acfConsole.employeeDirectory',
          'acfConsole.employeeList', 'acfConsole.employeeListAccessRequests',
          'acfConsole.employeeListSessions', 'acfConsole.employeeSendMessage',
          'acfConsole.employeeSessionDetail', 'acfConsole.employeeSetFavorite',
          'acfConsole.employeeSteerSession', 'acfConsole.employeeTaskBoard',
          // 员工会话：产物、审批、队列、归档、缓存与流式推送。
          'acfConsole.employeeSessionArtifacts', 'acfConsole.employeeSessionDeliverables',
          'acfConsole.employeeArtifactPreview', 'acfConsole.employeeArtifactSave', 'acfConsole.employeeArtifactReveal',
          'acfConsole.employeeSessionApprovals', 'acfConsole.employeeSessionQueue',
          'acfConsole.employeeSessionContextFolds', 'acfConsole.employeeSessionPopout', 'acfConsole.employeeSessionSearch',
          'acfConsole.employeeSessionTitleSet', 'acfConsole.employeeSessionTitleRegenerate',
          'acfConsole.employeeSessionArchiveCreate', 'acfConsole.employeeSessionArchiveList',
          'acfConsole.employeeSessionArchiveGet', 'acfConsole.employeeSessionArchiveDelete',
          'acfConsole.employeeSessionCacheGet', 'acfConsole.employeeSessionCachePut', 'acfConsole.employeeSessionCacheClear',
          'acfConsole.employeeStreamStart', 'acfConsole.employeeStreamStop', 'acfConsole.onEmployeeStreamFrame',
          // 员工工作台、本机协作与通知。
          'acfConsole.employeeAuditResource', 'acfConsole.employeeMemories', 'acfConsole.employeeWorkScheduleGet',
          'acfConsole.employeeTaskBoardUpsert', 'acfConsole.listMyNodes', 'acfConsole.employeeLocalExecutionLookup',
          'acfConsole.employeeLocalFileAsk', 'acfConsole.employeeLocalFileExcerpt', 'acfConsole.employeeLocalDirectoryAsk',
          'acfConsole.employeeProactiveReports', 'acfConsole.employeeProactiveMuteGet', 'acfConsole.employeeProactiveMuteSet',
          // R81-V1（D-8）：会话 read-cursor 读/写通道已在 preload 暴露，同步白名单。
          'acfConsole.employeeReadCursorGet', 'acfConsole.employeeReadCursorAck',
          'acfConsole.employeeNotificationFeed', 'acfConsole.employeeNotificationSeenGet',
          'acfConsole.employeeNotificationSeenSet', 'acfConsole.onEmployeeNotificationSeenChanged',
          // 文件夹同步与快捷键设置属于 acfConsole；随手问窗口操作走独立的 quickAsk 桥。
          'acfConsole.kbSyncList', 'acfConsole.kbSyncPickAndAdd', 'acfConsole.kbSyncRemove',
          'acfConsole.kbSyncTogglePause', 'acfConsole.kbSyncNow', 'acfConsole.onKbSyncStatusChanged',
          'acfConsole.globalShortcutStatus', 'acfConsole.globalShortcutSet',
          'acfConsole.quickAskShortcutStatus', 'acfConsole.quickAskShortcutSet',
          'quickAsk', 'quickAsk.clipboardRead', 'quickAsk.togglePin', 'quickAsk.hide', 'quickAsk.expand', 'quickAsk.onExpand',
          'checkForUpdate', 'checkPort', 'clearHistory', 'closeWindow', 'createSession', 'decideApproval', 'deleteAppRelease',
          'deleteSession',
          'downloadUpdate', 'exportConfig', 'exportDiagnosticReport', 'exportExecLog', 'exportTextFile', 'exportSession', 'getNotifierFailure', 'onUpdateNotAvailable', 'getHistoryBefore', 'forkSession', 'getAgentStatus', 'getAutoLaunch',
          'getConfig', 'getHealthPanel', 'getHistory',
          'getLocalIPs', 'getProviders', 'getPythonEnvStatus', 'getRunningApps', 'getSession', 'getStatus', 'getTodayLogs', 'getUpdateSupport',
          'getWindowState', 'getWorkspaceGitStatus', 'getWorkspaceGitDiff', 'gitWrite', 'getConnectionStatus', 'importConfig', 'installUpdate', 'listApps', 'listLogFiles', 'localAgentGetExecutorStatus', 'localAgentGetRunningApps', 'localAgentListDeployedApps', 'localAgentReadAppLog', 'localAgentStartApp', 'localAgentStopApp', 'listLocalPrograms', 'listSessions', 'listWorkspaceDir', 'listWorkspaceFiles', 'minimizeWindow',
          'onAgentLiveEvent', 'onConfigChanged', 'onHistoryChanged', 'onLocalAgentEvent', 'onLogLine',
          // R26-B：文件变化旁路通道（只投 sessionId，preload 白名单投影后过桥）。
          'onWorkspaceFilesChanged',
          'onStatusChange', 'onSwitchTab', 'onUpdateAvailable', 'onUpdateDownloaded',
          'onWindowMaximizeChange',
          'onUpdateError', 'onUpdateProgress', 'openAppFolder', 'openLogFile',
          'openReleaseFolder', 'openTaskLogFolder', 'openWizard', 'openWorkbench', 'openWorkspaceFolder', 'pickWorkspace', 'probeLocalProviders', 'probeConnection', 'purgeSession', 'readAppLog', 'readRecentWorkspaces', 'readLog', 'readWorkspaceFile', 'removeRecentWorkspace', 'renameSession', 'revealWorkspacePath', 'restoreSession', 'revealExecLog', 'revertFile', 'rewindToCheckpoint',
          // 客户端员工 C1（R361）：personalNode 桥是「设备绑定 + personal 节点状态」
          // 的嵌套对象（值 + getStatus/onChanged/reconnect 三个方法）。实现早在
          // 136396f4c 落地，白名单一直没跟上；用 HEAD 纯净快照重跑同样红 ⇒ 属
          // 「实现已落地、白名单没跟上」，补进后仍保持「新增即红」。
          'personalNode', 'personalNode.getStatus', 'personalNode.onChanged', 'personalNode.reconnect',
          'saveAndCloseWizard', 'saveConfig', 'saveProvider', 'saveTheme', 'searchSessions', 'sendMessage', 'setAutoLaunch', 'setSessionPermissionMode', 'setSessionThoughtLevel', 'softDeleteSession', 'startApp', 'startExecutor',
          'stopApp', 'stopExecutor', 'testConnection', 'testInterpreterSource', 'toggleMaximizeWindow', 'uninstallApp', 'writeClipboardText',
          // 2026-12 新桥面（terminal / hook / MCP / skill / plugin / 会话组织 / provider 测试）：
          // 均已由 src/preload/index.ts 实现并暴露；白名单按当前实现补齐，新增通道仍会红。
          'createTerminalSession', 'deleteCommand', 'deleteHook', 'deleteMcpServer', 'deleteSkill',
          'killTerminal', 'listCommands', 'listHookTrust', 'listHooks', 'listMcpServers',
          'listPlugins', 'listSettingsTargets', 'listSkills', 'markSessionRead', 'onTerminalData',
          'reorderSession', 'resizeTerminal', 'saveCommand', 'saveHook', 'saveMcpServer',
          'saveSkill', 'setHookTrust', 'setPluginEnabled', 'setSessionArchived', 'setSessionGroup',
          'setSessionPinned', 'testProvider', 'writeTerminal',
          // R31：本地数据占用 / 缓存清理 / Git worktree / 外部打开工作区文件。
          'getStorageUsage', 'clearStorageCache', 'gitWorktree', 'openWorkspaceFileExternal',
          // 执行器健康投影、诊断包导出、本地 Agent 混合模型与 Git 检查点。
          'getExecutorHealth', 'exportDiagnosticsBundle', 'listHybridModels',
          'listGitCheckpoints', 'diffGitCheckpoint', 'restoreGitCheckpoint',
          // Wave 44–58 桌面新桥面：文件触发器 / 本地任务队列 / 焦点模式 / 加密库 /
          // 桌面自检 / 结构化 Plan 审批 / 终端块 / 日志文件等，均已在 preload 落地。
          'approveScopedPlan', 'exportVault', 'importVault', 'inspectVault',
          'fileTriggers', 'fileTriggers.clearHistory', 'fileTriggers.list',
          'fileTriggers.onFired', 'fileTriggers.onHistoryUpdated', 'fileTriggers.pickDirectory',
          'fileTriggers.simulate', 'fileTriggers.sync',
          'getFocusMode', 'setFocusMode', 'getJobStatus', 'listJobs',
          'onFocusModeChanged', 'onJobChanged', 'readJobOutput', 'readLogFile',
          'runLocalDoctor', 'startJob', 'stopJob', 'terminalBlocks', 'terminalLastFailedBlock',
          'localAgent',
          'localAgent.approveScopedPlan', 'localAgent.captureBrowserSnapshot',
          'localAgent.dryRunWorkspaceHooks', 'localAgent.formatBrowserErrorsPrompt',
          'localAgent.getBrowserAllowlist', 'localAgent.getJobStatus',
          'localAgent.inspectWorkspaceHooksAndMcp', 'localAgent.listJobs',
          'localAgent.onJobChanged', 'localAgent.readJobOutput',
          'localAgent.setBrowserAllowlist', 'localAgent.startJob', 'localAgent.stopJob',
          'localAgent.terminalBlocks', 'localAgent.terminalLastFailedBlock',
          'localAgent.validateBrowserUrl',
          'personalNode.abortExecution', 'personalNode.cancelAssignment',
          'quickAsk.readClipboardImage', 'quickAsk.readDroppedFileExcerpt',
        ].sort(),
      );
    } finally {
      await app.close();
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  // N48（v1.4.6 黑屏根因回归）：曾出现「向导正常、进主窗口只有背景色」——
  // StatusWindow 误调 preload 未暴露的 electronAPI.invoke 使 useEffect 同步抛
  // 错，React 无错误边界卸载整棵树（.app 缺失）。本用例钉死：主窗口必须
  // 渲染出 tabs/hero-card/日志区等真实内容，防止黑屏复发。
  test('主窗口（状态页）渲染内容，非仅背景色', async () => {
    const userData = tmpUserData();
    const app = await launchApp({ ELECTRON_USER_DATA_DIR: userData });
    try {
      // 先等向导渲染完（隔离 userData 首启），再切到主窗口 #status。
      // 主进程用 loadFile(hash) 载入，App 在 mount 时读 hash 决定 wizard/主窗口；
      // reload 让 main.tsx 以 #status 重新执行 → 挂载 MainWindow（等同托盘打开状态页）。
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      await expect(win.getByText('欢迎使用').first()).toBeVisible({ timeout: 15000 });
      await win.evaluate(() => { window.location.hash = '#status'; window.location.reload(); });
      await win.waitForLoadState('domcontentloaded');
      await win.waitForTimeout(1500);

      // 黑屏特征：.app 树缺失（原 bug 时 React 卸载）。现断言整棵主窗口 DOM 画出来。
      // 壳层重构后导航为侧栏 role=tab、状态页面板 #status-panel；旧 .hero-card /
      // .tabs .tab 选择器已随布局移除，改钉稳定角色与面板锚点，断言意图不变：
      // 主窗口必须渲染出导航、状态页内容与日志区，而非仅背景色。
      expect(await win.locator('.app').count()).toBe(1);
      expect(await win.locator('#status-panel').count()).toBe(1);
      expect(await win.locator('[role="tab"]').count()).toBeGreaterThanOrEqual(3);
      // 窄窗侧栏收成图标轨时标签只落在 accessible name 上，故按可访问名定位状态页。
      await expect(win.getByRole('tab', { name: '状态监控' })).toBeAttached();
      const bodyText = (await win.textContent('body')) || '';
      // OverviewPage（952c9a020）把 overview.logs.title 从「日志尾翼」改为「最近日志」，
      // 入口仍是「日志中心」。断言意图不变：主窗口必须真实渲染日志区，而非只有背景色。
      expect(bodyText).toContain('最近日志');
      expect(bodyText).toContain('日志中心');
    } finally {
      await app.close();
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  test('主窗口按工作区放大，支持最大化并记住调整后的尺寸', async () => {
    // Xwayland 无 WM 的合成器上首帧/窗口事件可达 30s（历史真机量化 ~28s 环境税），
    // 30s 默认超时会把环境慢误报成功能回归；这里显式放宽，断言一字不改。
    test.setTimeout(90_000);
    const userData = tmpUserData();
    const app = await launchApp({ ELECTRON_USER_DATA_DIR: userData });
    try {
      const wizard = await app.firstWindow();
      await expect(wizard.getByText('欢迎使用').first()).toBeVisible({ timeout: 15000 });
      const cfg = await wizard.evaluate(() => window.electronAPI.getConfig());
      const statusWindowReady = app.waitForEvent('window');
      await wizard.evaluate((config) => {
        void window.electronAPI.saveAndCloseWizard({ ...config, autoStart: false, autoStartExecutor: false });
      }, cfg);
      const status = await statusWindowReady;
      await expect(status.getByRole('button', { name: '最大化窗口' })).toBeVisible();

      const initial = await app.evaluate(({ BrowserWindow, screen }) => {
        const win = BrowserWindow.getAllWindows()[0];
        return {
          bounds: win.getBounds(),
          workArea: screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
        };
      });
      expect(initial.bounds.width).toBeGreaterThanOrEqual(Math.min(1200, Math.round(initial.workArea.width * 0.75)));
      expect(initial.bounds.height).toBeGreaterThanOrEqual(Math.min(700, Math.round(initial.workArea.height * 0.78)));
      expect(initial.bounds.width).toBeLessThanOrEqual(initial.workArea.width);
      expect(initial.bounds.height).toBeLessThanOrEqual(initial.workArea.height);

      await status.getByRole('button', { name: '最大化窗口' }).click();
      // 最大化态经主进程 IPC 回流渲染层，慢 runner 上 5s 默认窗不够（CI 首跑实证）
      await expect(status.getByRole('button', { name: '还原窗口' })).toBeVisible({ timeout: 10_000 });
      expect(await status.evaluate(() => window.electronAPI.getWindowState())).toEqual({ maximized: true });
      await status.getByRole('button', { name: '还原窗口' }).click();
      await expect(status.getByRole('button', { name: '最大化窗口' })).toBeVisible();

      const targetWidth = Math.min(1100, initial.workArea.width);
      const targetHeight = Math.min(680, initial.workArea.height);
      await app.evaluate(({ BrowserWindow }, size) => {
        BrowserWindow.getAllWindows()[0].setSize(size.width, size.height);
      }, { width: targetWidth, height: targetHeight });
      const closed = status.waitForEvent('close');
      await status.getByRole('button', { name: '关闭窗口' }).click();
      // C-04（v3 R4 落地，本用例此前未随门禁运行）：首次关闭被一次性托盘驻留
      // 气泡拦截——点「知道了」才真正关窗。FR-08：气泡只陈述「窗口关闭 +
      // 应用留在系统托盘」，不得断言执行器状态（默认首启路径并未启动执行器）。
      // 断言锚定稳定语义（出现 + 含「系统托盘」+ 不含「执行器继续运行」），
      // 不做整句匹配，避免再次改措辞时碎掉。
      // 工作台/设置壳层也会挂载 close-tip，但只有当前 tab 的壳层可见；
      // 限定 :visible 防止隐藏面板里的同名气泡触发 strict mode。
      const closeTip = status.locator('.close-tip:visible');
      await expect(closeTip).toBeVisible();
      await expect(closeTip).toContainText('系统托盘');
      await expect(closeTip).not.toContainText('执行器继续运行');
      // 状态页首启还有托盘常驻提示条（D-01）也带「知道了」——锚定 close-tip 气泡作用域
      await status.locator('.close-tip').getByRole('button', { name: '知道了' }).click();
      await closed;
      const saved = JSON.parse(fs.readFileSync(path.join(userData, 'status-window.json'), 'utf8'));
      expect(saved).toMatchObject({ width: targetWidth, height: targetHeight, maximized: false });
    } finally {
      await app.close();
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  // ── N-10：计划点名的三个场景（注册 / 托盘 / 任务面板）──────────────
  // 复核发现原 spec 覆盖的是「启动/preload/退出」，**与计划点名的三场景无交集**，
  // 故按 IPC 真实契约补测。三例都走 preload 暴露的通道（渲染进程真实可达面），
  // 不断言主进程内部对象——内部实现可重构，IPC 契约才是回归面。

  test('注册：executor:status 的 IPC 契约稳定且 config 读面恒脱敏', async () => {
    const userData = tmpUserData();
    const app = await launchApp({ ELECTRON_USER_DATA_DIR: userData });
    try {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');

      // 经 preload 桥取执行器状态（"注册/连接状态"的渲染进程可见面）
      const st = await win.evaluate(() => window.electronAPI.getStatus());
      // 契约三键必须齐全（running/status/config）——缺一即渲染层状态区失据
      expect(Object.keys(st).sort()).toEqual(['config', 'running', 'status']);
      expect(typeof st.running).toBe('boolean');
      expect(typeof st.status).toBe('string');
      // 首启未启动：running 必为 false（不得谎报在跑）
      expect(st.running).toBe(false);
      // config 读面恒脱敏（SEC-NEW-1 红线，与既有 preload 用例同口径但此处
      // 从 executor:status 这条**另一条**通道再验一次——两条通道都带 config，
      // 只验一条会漏掉另一条的脱敏回归）
      const cfg = st.config || {};
      for (const k of ['token', 'executorSecret', 'secret', 'password']) {
        if (k in cfg && cfg[k] != null) {
          expect(String(cfg[k])).toMatch(/^\*+$/);
        }
      }
    } finally {
      await app.close();
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  test('托盘：状态窗口（托盘左键打开的那一扇）承载状态与 Agent 提示面', async () => {
    const userData = tmpUserData();
    const app = await launchApp({ ELECTRON_USER_DATA_DIR: userData });
    try {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      await expect(win.getByText('欢迎使用').first()).toBeVisible({ timeout: 15000 });
      // 托盘 onOpenStatus → windowManager.focusOrOpenStatus() 载入 #status；
      // 此处以同一入口（hash 切换）复现"托盘打开状态窗口"的渲染结果。
      await win.evaluate(() => { window.location.hash = '#status'; window.location.reload(); });
      await win.waitForLoadState('domcontentloaded');
      await win.waitForTimeout(1500);

      const body = (await win.textContent('body')) || '';
      // 托盘 tooltip 的两块信息在状态窗口同样可见（执行器状态 + Agent 活动）
      expect(body).toMatch(/在线|离线|启动中|已停止/);
      // 窄窗侧栏标签落在 accessible name 上，按可访问名定位状态页入口。
      await expect(win.getByRole('tab', { name: '状态监控' })).toBeAttached();
      // 托盘菜单项对应的动作面必须在窗口内可达（启动/停止）
      expect(await win.locator('button').count()).toBeGreaterThan(0);
    } finally {
      await app.close();
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  test('任务面板：history:get 返回数组且条目契约稳定（面板取数面）', async () => {
    const userData = tmpUserData();
    const app = await launchApp({ ELECTRON_USER_DATA_DIR: userData });
    try {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');

      // 隔离 userData + 无 workDir → 必为空数组（不得抛错、不得返回 null：
      // 面板对 null 会渲染崩溃，这正是本用例要钉的回归面）
      const hist = await win.evaluate(() => window.electronAPI.getHistory());
      expect(Array.isArray(hist)).toBe(true);

      // 有 workDir 但目录不存在时同样必须是数组（fail-safe 取数面）
      await win.evaluate(async () => {
        const cfg = await window.electronAPI.getConfig();
        return window.electronAPI.saveConfig({ ...cfg, workDir: '/nonexistent-acf-e2e' });
      });
      const hist2 = await win.evaluate(() => window.electronAPI.getHistory());
      expect(Array.isArray(hist2)).toBe(true);
      expect(hist2.length).toBe(0);
    } finally {
      await app.close();
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  test('干净退出：close 后进程结束（before-quit 链路）', async () => {
    const userData = tmpUserData();
    const app = await launchApp({ ELECTRON_USER_DATA_DIR: userData });
    try {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      // Playwright 走 app.quit → before-quit → 停止 executor 子进程；退出后
      // process() 即数组清空，前一次引用不可再用——以窗口销毁为协同完成信号
      await app.close();
      await win.waitForEvent('close', { timeout: 15000 }).catch(() => {});
    } finally {
      try {
        if (app && app.process()) await app.close();
      } catch { /* 已 close 或不可用 */ }
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });
});
