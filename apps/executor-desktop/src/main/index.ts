// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 927 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { app, BrowserWindow, Menu, dialog, powerMonitor, powerSaveBlocker, nativeTheme, ipcMain as electronIpcMain } from 'electron';
import { ConfigStore } from './config-store';
import { ExecutorProcess } from './executor-process';
import { AgentWorkerHandle } from './agent-worker-process';
import {
  buildAgentWorkerSpawnEnv,
  resolveAgentBrowsersPath,
  resolveAgentWorkerEntry,
  type AgentWorkerPathInput,
} from './agent-worker-paths';
import { RuntimeProvisioner } from './runtime-provisioner';
import type { AgentHostConfig } from './agent/agent-host';
import type { AgentLiveEvent } from './agent/agent-events';
import type { AgentStatusSnapshot } from './agent-status-view';
import { agentHostIdentity as buildAgentHostIdentity, agentHostTransition } from './agent-host-lifecycle';
import { HeartbeatMonitor } from './heartbeat';
import { TrayManager } from './tray';
import { WindowManager } from './window-manager';
import { registerIpcHandlers, startHeartbeat, sweepReleasesWithCurrentConfig, openTaskLogFolder } from './ipc-handlers';
import { registerQuickAskIpc } from './quick-ask-ipc';
import { getQuickAskWindow, setQuickAskResolvedTheme, toggleQuickAskWindow } from './quick-ask-window';
import {
  disposeLocalAgentRuntime,
  selectSafeDialogParentWindow,
  setLocalAgentDialogParentResolver,
  setLocalSessionAttentionHandler,
} from './local-agent/ipc';
import { PowerHoldManager } from './power-hold';
import { createQuitGuard } from './quit-guard';
import { FileWatchTriggerManager } from './local-triggers/file-watch-triggers';
import { loadPersistedFileWatchRules } from './local-triggers/file-watch-triggers-ipc';
import { localAgentService } from './local-agent/service';
import { getDefaultLocalJobRegistry } from './local-agent/job-registry';
import {
  activeEmployeeStreamCount,
  onAllEmployeeStreamsStopped,
} from './acf-console/employee-stream';
import { getAutoLaunchEnabled, setAutoLaunchEnabled } from './autolaunch';
import { initUpdater, setUpdateAvailableNotifier, checkForUpdatesFromTray } from './updater';
import { Notifier, type NotifierFocusModeState } from './notifier';
import { startEmployeeAttentionPolling } from './acf-console/employee-attention-wiring';
import { startKbFolderSync, stopKbFolderSync } from './acf-console/kb-folder-sync';
import { HistoryWatcher, metaDirFor } from './history-watcher';
import { scanRunningCount } from './running-count';
import { resolveStoredTheme } from './theme-bridge';
import { createCrashGuard } from './crash-guard';
import { resolveTrayLocale } from './tray-texts';
import { resolveUiLanguage, UI_LANGUAGE_DEFAULT } from './ui-language';
import { uiText } from './ui-texts';
import * as path from 'path';
import log, { applyLogLevel, initLogCleanup } from './logger';
import { parseCliDispatch } from './cli-dispatch';
import { createWorkbenchWindow, getWorkbenchWindow, isWorkbenchSender, setWorkbenchResolvedTheme, WORKBENCH_EVENT_CHANNEL } from './workbench-window';
import { registerWorkbenchIpcHandlers } from './workbench-ipc';
import { createGuardedIpcMain } from './ipc-sender-guard';
import { resolveRendererIndex } from './window-manager';
import { readLocalFileSelection, WORKBENCH_EVENT_REPLAY_MAX } from './workbench-window-helpers';
import { PersonalNodeLifecycle } from './personal-node/lifecycle';
import { setPersonalNodeManager } from './personal-node/manager';
import { setEmployeeWindowOpener } from './acf-console/deps';
import { getActiveContext } from './acf-console/auth';
import { heartbeatNode, offlineNode, registerPersonalNode } from './personal-node/node-client';
// FR-09：托盘「打开配置」与 second-instance 共用的主进程判据（纯函数，零 electron 依赖）。
import { setupEntryMode } from './setup-judgment';
// R31：acf:// 系统深链 → TabSwitchDetail 白名单解析（纯模块，零 electron 依赖）。
import { deepLinkFromArgv, parseDeepLink } from './deeplink';

/**
 * i18n-DESK-01：主进程侧读取「界面语言」设置的唯一入口。
 *
 * `configStore` 在本文件下方才构造（第 69 行附近的 `export const configStore`），
 * 而崩溃兜底必须在它之前注册——这里的 `try` 兜的就是"配置存储还没构造好就崩了"
 * 的窗口期：此时读不到设置，返回 undefined = 回落系统语言自动判定（绝不能在
 * 崩溃处理器里再抛一个 ReferenceError，那会把兜底本身变成第二次崩溃）。
 * 另外 ConfigStore.get 读的是已落盘配置，defaults 保证旧配置文件也能读到 'zh'。
 */
function savedUiLanguage(): string | undefined {
  try {
    return configStore.get('uiLanguage') ?? UI_LANGUAGE_DEFAULT;
  } catch {
    return undefined;
  }
}

/**
 * 首启窗口目标（ONE-LINE-START）：默认直入工作台；ACF_FORCE_WIZARD=1 时仍强制
 * 弹向导，让既有 Wizard E2E 无需改动即可继续验证平台连接路径。
 * 抽成无依赖纯函数，selftest 可真执行判定，不靠源码静态断言猜行为。
 */
export type StartupWindowMode = 'wizard' | 'workbench' | 'status';
export function startupWindowMode(configured: unknown, forceWizard: boolean): StartupWindowMode {
  if (forceWizard) return 'wizard';
  if (configured === true) return 'status';
  return 'workbench';
}

// WIN-DISPLAY-HWACCEL (1.4.5 hotfix / N48)：部分 Windows 机器/显卡驱动上，
// Chromium 硬件加速合成失败会表现为「窗口有背景色但内容黑屏」——与 v1.4.4
// 修复透明后用户实测吻合。该故障不影响托盘/主进程，日志也往往无报错。
// 对小体量托盘应用而言，强制关闭硬件加速（软件合成，SwiftShader/Windows
// D2D/Skia 兜底）是彻底消除此类黑屏的标准、稳妥方案。
// 必须在 app ready / 任何窗口创建前调用才生效。
app.disableHardwareAcceleration();

// QA-12：e2e 隔离通道——冒烟用例经 env 覆盖 userData 指向临时目录，
// 绝不触碰开发者真实配置；未设置时行为与旧版逐字节一致。
if (process.env.ELECTRON_USER_DATA_DIR) {
  app.setPath('userData', process.env.ELECTRON_USER_DATA_DIR);
}

// B-7：单实例锁必须**先于** ConfigStore 构造。旧实现先 new ConfigStore()
// （内含 token 就地加密迁移等**写盘副作用**，且读的是即将被覆盖的 userData）
// 再抢锁——第二实例会先跑一遍这些副作用、与第一实例竞争同一配置文件，然后
// 才默默退出；锁抢不到的瞬间越早退出，竞态窗口越小。
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// before-quit 是同步事件，Electron 不等 async 回调。
// 用 preventDefault 阻止退出，待 executor-node 子进程真正结束后再 quit。
let isQuitting = false;

// B-1①：主进程全局崩溃兜底。必须先于一切业务初始化注册，覆盖整个生命周期
// （含 ConfigStore 构造）。决策语义见 crash-guard.ts 头注：记录（每次）+
// dialog（一次，文案随 tray-texts 同款 locale 判定）+ 经既有 before-quit
// 停机序优雅停掉 executor-node 后退出；已在退出流程中时交还给既有链，
// 停机链挂死有 40s 硬超时兜底。全仓无 app.relaunch 先例，不做自动重启
// （避免把一次性故障放大成重启风暴）。
const crashGuard = createCrashGuard({
  logError: (message) => log.error(message),
  showErrorBox: (title, body) => dialog.showErrorBox(title, body),
  locale: () => resolveTrayLocale(() => app.getLocale(), savedUiLanguage()),
  isQuitting: () => isQuitting,
  quitApp: () => {
    try {
      quitGuard.markConfirmed();
    } catch {
      /* crash before quitGuard construction */
    }
    app.quit();
  },
  forceExit: (code) => process.exit(code),
});
process.on('uncaughtException', (err) => crashGuard.handle('uncaughtException', err));
process.on('unhandledRejection', (reason) => crashGuard.handle('unhandledRejection', reason));

export const configStore = new ConfigStore();
// P3-1：logLevel 不再是死字段——启动即按已保存配置设置桌面端文件日志级别。
applyLogLevel(configStore.get('logLevel'));
export const executorProcess = new ExecutorProcess();
export const heartbeat = new HeartbeatMonitor();
export const trayManager = new TrayManager();
export const windowManager = new WindowManager();
// C12（Wave 29）：把独立窗口入口注入 acf-console（渲染层 IPC 只到这一层）。
setEmployeeWindowOpener((input) => windowManager.openEmployeeSessionWindow(input));
// ⑤ 启动首窗底色：读后端镜像 config.theme 解析；system 跟随 nativeTheme 偏好兜底，
// 避免显式浅/暗用户重启后首窗边框/首绘闪错色。运行中切换走 theme:apply IPC 即时更新。
const initialResolvedTheme = resolveStoredTheme(configStore.get('theme'), nativeTheme.shouldUseDarkColors);
windowManager.setResolvedTheme(initialResolvedTheme);
setWorkbenchResolvedTheme(initialResolvedTheme);
setQuickAskResolvedTheme(initialResolvedTheme);
// 系统主题切换时（配置为 system / 未配置），同步扇出到主窗/向导、独立工作台与 Quick-Ask 浮窗。
nativeTheme.on('updated', () => {
  if (configStore.get('theme') === 'system' || configStore.get('theme') === undefined) {
    const resolved = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    windowManager.setResolvedTheme(resolved);
    setWorkbenchResolvedTheme(resolved);
    setQuickAskResolvedTheme(resolved);
  }
});
// DSK-04：系统通知（任务终态 / 执行器离线）
export const notifier = new Notifier();
// R9 #8：引用计数型 OS 防休眠守卫（执行器运行任务期间保持 prevent-app-suspension，退出自动释放）。
export const powerHold = new PowerHoldManager({
  blocker: powerSaveBlocker,
  log,
});
process.on('exit', () => powerHold.releaseAll());

let lastRunningCount = 0;

function broadcastFocusModeChanged(state: NotifierFocusModeState): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('notifier:focus-mode-changed', state);
    }
  }
}

// Wave 55 DESKTOP-3: 本地文件监听触发器管理器（支持安全路径守卫、防抖/冷却、小时限流与干跑模拟）。
export const fileWatchTriggerManager = new FileWatchTriggerManager({
  onTrigger: (payload) => {
    log.info(
      `[file-triggers] fired rule=${payload.ruleId} target=${payload.targetKind}:${payload.targetId} path=${payload.relativePath}`,
    );
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('fileTriggers:fired', payload);
      }
    }
  },
  onHistoryEntry: (entry) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('fileTriggers:history-updated', entry);
      }
    }
    quitGuard.notifyWorkDrained();
  },
  onPendingWorkChanged: (pendingCount) => {
    if (pendingCount === 0) {
      quitGuard.notifyWorkDrained();
    }
  },
  onError: (err) => {
    log.warn(`[file-triggers] rule=${err.ruleId}: ${err.message}`);
  },
});

// Wave 55 DESKTOP-2 (R9 #8) + Wave 57 DESKTOP-2: 活跃运行时退出保护——仅在有运行中任务/后台作业/流/待落盘本地任务时拦截 before-quit。
export const quitGuard = createQuitGuard({
  getActiveWork: () => {
    const runningExecutions =
      (executorProcess.isRunning() ? lastRunningCount : 0)
      + getDefaultLocalJobRegistry().getActiveJobCount();
    const localWork = localAgentService.getActiveWorkCounts();
    const activeStreams = activeEmployeeStreamCount() + localWork.activeRuns;
    const pendingTasks = localWork.queuedRuns;
    const activeFileTriggers = fileWatchTriggerManager
      .getAllRuleStatuses()
      .reduce((sum, status) => sum + status.pendingDebounceCount, 0);
    return {
      runningExecutions,
      activeStreams,
      pendingTasks,
      activeFileTriggers,
    };
  },
  getLocale: () => resolveUiLanguage(() => app.getLocale(), savedUiLanguage()),
  confirmQuit: async (summary) => {
    const parent = getSafeDialogParentWindow();
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      title: summary.title,
      message: summary.message,
      detail: summary.detail,
      buttons: [
        summary.buttons.cancel,
        summary.buttons.waitAndQuit,
        summary.buttons.quitNow,
      ],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const res = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);
    if (res.response === 1) return 'wait_and_quit';
    if (res.response === 2) return 'quit_now';
    return 'cancel';
  },
  onForceQuit: () => app.quit(),
  log,
});

onAllEmployeeStreamsStopped(() => {
  quitGuard.notifyWorkDrained();
});

localAgentService.onActiveWorkChanged(() => {
  quitGuard.notifyWorkDrained();
});

// Wave 57 DESKTOP-2: 本地后台作业活跃计数联动 OS 防休眠守卫与退出保护排空信号。
const localJobRegistry = getDefaultLocalJobRegistry();
localJobRegistry.onActiveCountChanged((count) => {
  powerHold.setHold('local-background-jobs', count > 0);
  if (count === 0) {
    quitGuard.notifyWorkDrained();
  }
});

/**
 * P1 #7：获取安全的可见原生对话框父窗。
 * 优先返回当前聚焦且可见的非销毁主窗口（排除隐藏/浮层 quickAskWindow），
 * 其次返回第一个可见的非销毁非 quickAskWindow 窗口，全部不可用时返回 null（无父窗弹框）。
 */
export function getSafeDialogParentWindow(): BrowserWindow | null {
  return selectSafeDialogParentWindow({
    focused: BrowserWindow.getFocusedWindow(),
    all: BrowserWindow.getAllWindows(),
    quickAskWindow: getQuickAskWindow(),
  });
}

/**
 * C1（R361）：本机 personal 节点生命周期。
 *
 * 构造在这里而不是 personal-node 模块内部：它依赖 configStore 单例、electron
 * app 版本与窗口广播，三项都只有本文件能安全拿到。真正的网络动作在首次
 * `start()`（whenReady 后）/ 登录成功钩子里发生，构造期不碰网络。
 */
export const personalNodeManager = new PersonalNodeLifecycle({
  store: {
    getPersonalNode: () => configStore.getPersonalNode(),
    setPersonalNode: (binding) => configStore.setPersonalNode(binding),
    clearPersonalNodeBinding: () => configStore.clearPersonalNodeBinding(),
  },
  client: {
    register: registerPersonalNode,
    heartbeat: heartbeatNode,
    offline: offlineNode,
  },
  session: () => {
    const ctx = getActiveContext();
    if (!ctx) return null;
    return { userId: ctx.session.user.id, username: ctx.session.user.username };
  },
  clientVersion: () => app.getVersion(),
  broadcast: (status) => broadcastPersonalNodeChanged(status),
  log: { info: (message) => log.info(message), warn: (message) => log.warn(message) },
});
setPersonalNodeManager(personalNodeManager);

// getHistory 推送化（战役遗留 #4）：meta 目录（executor-node 子进程写）的
// 文件变更哨。fs.watch + debounce → 广播 history:changed，历史页/状态页据此
// 刷新（10s 轮询退役，60s 兜底轮询保留为 fs.watch 失灵的最后一张网）。
// 生命周期与 notifier.startMetaPolling 同轨：启动 + config:save 热同步两处
// re-arm（syncNotifierWithConfig）。
function broadcastHistoryChanged(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('history:changed');
    }
  }
}

/** C1：本机节点状态广播（四页与工作台窗口都可订阅；无窗口时静默跳过）。 */
function broadcastPersonalNodeChanged(status: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('personalNode:changed', status);
    }
  }
}

/**
 * ① 托盘实时活动计数：复用既有 meta 目录通道（与 history:get / notifier 同源），
 * 扫描当前 running 记录数注入托盘。数据源是本地落盘 meta，不轮询后端、不新增
 * IPC。任何扫描异常只落日志，不影响托盘 / 执行器主链。
 */
function refreshRunningCount(): void {
  try {
    if (!executorProcess.isRunning()) {
      lastRunningCount = 0;
      trayManager.setRunningCount(0);
      powerHold.setHold('executor-running-tasks', false);
      quitGuard.notifyWorkDrained();
      return;
    }
    const workDir = configStore.get('workDir');
    const count = scanRunningCount(metaDirFor(workDir));
    lastRunningCount = count;
    trayManager.setRunningCount(count);
    powerHold.setHold('executor-running-tasks', count > 0);
    if (count === 0) {
      quitGuard.notifyWorkDrained();
    }
  } catch (err) {
    log.warn(`refresh running count failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export const historyWatcher = new HistoryWatcher({
  onChange: () => {
    broadcastHistoryChanged();
    refreshRunningCount();
  },
});

/**
 * R31：系统深链（acf://）统一路由。解析失败（null）返回 false，调用方保持
 * 既有行为；open-url 可能早于 ready 到达（macOS 冷启动），先缓存到 ready 后消费。
 */
let pendingOpenUrl: string | null = null;

function routeDeepLink(raw: string | null | undefined): boolean {
  const detail = parseDeepLink(raw);
  if (!detail) return false;
  try {
    windowManager.openDeepLink(detail);
    return true;
  } catch (err) {
    log.error(`[deeplink] open failed: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

app.on('open-url', (event, url) => {
  event.preventDefault();
  if (!app.isReady()) {
    pendingOpenUrl = url;
    return;
  }
  routeDeepLink(url);
});

app.on('second-instance', (_event, argv) => {
  // R31：系统深链（acf://）最先路由；解析失败时完全走既有路径。
  if (routeDeepLink(deepLinkFromArgv(argv))) return;
  // --workbench：第二实例带此旗标时，直接聚焦/打开工作台，不改变四页行为。
  if (argv.slice(2).includes('--workbench')) {
    try {
      createWorkbenchWindow({
        getWorkbenchUrl: () => configStore.get('adminApiUrl'),
        log,
        getTheme: () => resolveStoredTheme(configStore.get('theme'), nativeTheme.shouldUseDarkColors),
      });
    } catch (err) {
      log.error(`[workbench] open failed from second-instance: ${err instanceof Error ? err.message : String(err)}`);
    }
    return;
  }
  // FR-09：与托盘 onOpenConfig 共用同一份「已走完连接流程」判据（setupEntryMode
  // → hasCompletedSetup）。configured 仍是主进程独占的安全标志，这里不改它；
  // 配置页保存后 adminApiUrl 非空即视为已连接，不再重复弹 5 步向导。
  // ACF_FORCE_WIZARD=1 由 setupEntryMode 优先走向导，E2E 平台连接链路保持可验证。
  const secondMode = setupEntryMode(configStore.getAll(), process.env.ACF_FORCE_WIZARD === '1');
  if (secondMode === 'wizard') windowManager.openWizard();
  else windowManager.focusOrOpenStatus();
});

// 托盘应用不随最后一个窗口关闭而退出
app.on('window-all-closed', () => undefined);

// P1 #6：macOS 点击 Dock 图标时重新唤出并聚焦主窗口（忽略预创建的隐藏 quickAskWindow）。
app.on('activate', () => {
  if (!app.isReady() || isQuitting) return;
  const quickAskWin = getQuickAskWindow();
  const visibleMain = BrowserWindow.getAllWindows().find(
    (win) => !win.isDestroyed() && win.isVisible() && win !== quickAskWin,
  );
  if (visibleMain) {
    if (visibleMain.isMinimized()) visibleMain.restore();
    visibleMain.show();
    visibleMain.focus();
    return;
  }
  const statusWin = windowManager.getStatusWindow();
  if (statusWin && !statusWin.isDestroyed() && statusWin.isMinimized()) {
    statusWin.restore();
  }
  const activateMode = setupEntryMode(configStore.getAll(), process.env.ACF_FORCE_WIZARD === '1');
  if (activateMode === 'wizard') windowManager.openWizard();
  else windowManager.focusOrOpenStatus();
});

app.on('will-quit', () => {
  powerHold.releaseAll();
  fileWatchTriggerManager.disposeAll();
  disposeLocalAgentRuntime();
});

// before-quit 是同步事件，Electron 不等 async 回调。
// 用 preventDefault 阻止退出，待 executor-node 子进程真正结束后再 quit。
// （isQuitting 声明已上移到崩溃兜底之前——兜底的 isQuitting 判定要覆盖
// before-quit 链本身，见文件顶部 B-1① 注释。）
app.on('before-quit', (e) => {
  if (isQuitting) return; // 第二次进来直接放行
  const guardResult = quitGuard.handleBeforeQuit(e);
  if (!guardResult.allowed) return;
  e.preventDefault();
  isQuitting = true;
  log.info('App quitting, stopping executor and heartbeat...');
  powerHold.releaseAll();
  fileWatchTriggerManager.disposeAll();
  disposeLocalAgentRuntime();
  // C1：best-effort 下线（内部 3s 硬上限），与执行器停机并行，不拖慢退出。
  void personalNodeManager.shutdown().catch((err: unknown) => {
    log.warn(`personal-node shutdown failed: ${err instanceof Error ? err.message : String(err)}`);
  });
  heartbeat.stop();
  historyWatcher.stop();
  stopKbFolderSync();
  // N-06①：agent worker 硬杀——中断的指派由 journal running 阶段恢复
  //（与崩溃恢复同语义），绝不阻塞退出链。
  agentHost?.kill();
  executorProcess.stop().finally(() => {
    app.quit(); // 子进程已退出，真正退出
  });
});

// N26 CLI 分发接线：只依据 --web/--tui/--agent 记一条模式日志，随后统一走既有
// whenReady 桌面壳流程（窗口 + renderer 内嵌 Web 内容，不新建第二套 UI）。仓库暂无
// 独立 TUI/Agent CLI 入口，故这两个旗标如实降级为默认桌面壳；冲突旗标由纯判定层
// fail-closed 为 null，同样明确记录并走默认启动，绝不让应用启动失败。
// 无分发旗标时这里零日志、零新行为，下方启动流程逐字保持原样。
const cliDispatch = parseCliDispatch(process.argv.slice(2));
if (cliDispatch === null) {
  log.warn('CLI 分发参数冲突：同时出现多个分发旗标，按默认桌面壳模式启动。');
} else if (cliDispatch.mode === 'web') {
  log.info('CLI 分发模式：web，沿用现有桌面壳窗口与内嵌 Web 内容。');
} else if (cliDispatch.mode === 'tui') {
  log.info('CLI 分发模式：tui，仓库暂无独立 TUI CLI 入口，降级为默认桌面壳启动。');
} else if (cliDispatch.mode === 'agent') {
  log.info('CLI 分发模式：agent，仓库暂无独立 Agent CLI 入口，降级为默认桌面壳启动。');
}

// 阶段 A（ADR-044）：`--workbench` 是**并存入口**，刻意不进 parseCliDispatch
// （那套三旗标/冲突降级语义逐字不动）。业务人员用这个旗标直接进中台工作台，
// 四页（wizard/status/config/history/apps）的启动流程完全不受影响。
const workbenchMode = process.argv.slice(2).includes('--workbench');

app.whenReady().then(async () => {
  // 移除默认菜单栏（File/Edit/View 等），Linux/Windows 上会显示原生菜单
  Menu.setApplicationMenu(null);
  // R31 & UX-F8：注册 acf:// 与 autocodeflow:// 深链协议（打包后由安装包写入系统协议表；开发态尽力而为）。
  try {
    app.setAsDefaultProtocolClient('acf');
    app.setAsDefaultProtocolClient('autocodeflow');
  } catch (err) {
    log.warn(`deeplink: setAsDefaultProtocolClient failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  log.info(`App ready. userData: ${app.getPath('userData')}`);
  // TR-10（顺带）：工作台 bounds 默认落 userData。旧默认 process.cwd() 在 Finder /
  // 开机自启启动时可能是只读目录或不一致的 cwd，导致位置不记忆、甚至污染仓库根。
  // 显式设置的环境变量（e2e 隔离）优先，不覆盖。
  process.env.ACF_WORKBENCH_BOUNDS_DIR ??= app.getPath('userData');

  // 初始化日志清理（自动删除旧日志）
  initLogCleanup();

  // 注入托盘回调
  trayManager.onStart = async () => {
    // B-1：start() 现在会因「端口被非本执行器占用」等启动期故障抛错——托盘
    // 是无人值守的路径，绝不能把 rejection 漏给全局兜底（那会退出整个应用）。
    // start() 已把状态置为 offline，这里只落日志并保住心跳不误启。
    try {
      await executorProcess.start(configStore.getAll());
    } catch (err) {
      log.error(`Executor start failed (tray): ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    // F-3: 传入 adminApiUrl——HeartbeatMonitor 增加直达中台的 /api/health 探针，
    // 与本地 /health/live 做 AND 逻辑（executor-node 子进程活着但中台链路断开时
    // 桌面也能感知离线）。
    // EXP-03：这条原本是**唯一**传对了参数、却是最少被走到的路径。现与其余
    // 四条统一收敛到 startHeartbeat()（同源读取端口 + adminApiUrl），
    // 避免"五处调用点各自传参、漏一个就静默退化"。
    startHeartbeat();
  };
  // P1-TRAY-STOP：与状态页 stopActionGate 三路确认对齐——托盘 stop 在 active
  // 时走原生模态确认。复用 ipc-handlers 的 showMessageBox 模式（无窗口也弹、
  // cancelId=0）与 ui-texts 双语文案；取消时 TrayManager 不落 stop。
  trayManager.confirmStop = async () => {
    const locale = resolveUiLanguage(() => app.getLocale(), savedUiLanguage());
    const win = getSafeDialogParentWindow();
    const options = {
      type: 'warning' as const,
      buttons: [uiText(locale, 'dialog.confirm.cancel'), uiText(locale, 'dialog.trayStop.accept')],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: uiText(locale, 'dialog.trayStop.title'),
      message: uiText(locale, 'dialog.trayStop.message'),
      detail: uiText(locale, 'dialog.trayStop.detail'),
    };
    const result = win
      ? await dialog.showMessageBox(win, options)
      : await dialog.showMessageBox(options);
    return result.response === 1;
  };
  trayManager.onStop = async () => {
    heartbeat.stop();
    await executorProcess.stop();
  };
  // R22：托盘「查看状态」必须把页签切回状态页（旧实现只 focus，用户停在
  // 历史/应用页时点它看不出任何变化；窗口关闭后新建又按 localStorage 恢复到
  // 旧页签）。走 openStatusTab 与其余三个托盘页签入口同形态。
  trayManager.onOpenStatus = () => windowManager.openStatusTab();
  // FR-09：托盘「打开配置」与 second-instance 共用 setupEntryMode 判据。
  // 未走完连接流程（含首启）仍开向导，与首次启动行为一致；已走完（向导完成
  // 或配置页已保存 adminApiUrl，configured 可能仍为 false）直接开配置页，
  // 不再重复弹 5 步向导。ACF_FORCE_WIZARD=1 由判据优先走向导。
  trayManager.onOpenConfig = () => {
    if (setupEntryMode(configStore.getAll(), process.env.ACF_FORCE_WIZARD === '1') === 'wizard') {
      windowManager.openWizard();
      return;
    }
    windowManager.openConfig();
  };
  trayManager.onOpenHistory = () => windowManager.openHistory();
  // V4-4：托盘菜单补齐第四 Tab（X-04）
  trayManager.onOpenApps = () => windowManager.openApps();
  // C11（Wave 29）：托盘「打开数字员工」——只调用既有入口，不改 window-manager。
  trayManager.onOpenEmployeeTab = () => windowManager.openEmployeeTab();
  // R9 #4：托盘快捷动作——Quick-Ask 浮窗与勿扰模式（30 分钟 / 关闭）。
  trayManager.onOpenQuickAsk = () => toggleQuickAskWindow();
  trayManager.onToggleFocusMode = (enableDnd30m) => {
    const next = enableDnd30m
      ? { mode: 'silent_digest' as const, untilMs: Date.now() + 30 * 60 * 1000 }
      : { mode: 'all' as const, untilMs: null };
    const state = notifier.setFocusMode(next);
    trayManager.setFocusMode(state);
  };
  notifier.onFocusModeChanged = (state) => {
    trayManager.setFocusMode(state);
    broadcastFocusModeChanged(state);
  };
  // P1 #7：向托盘与本地工作台 IPC 注入安全对话框父窗解析（排除隐藏 frameless quickAskWindow）。
  trayManager.getDialogParent = () => getSafeDialogParentWindow();
  setLocalAgentDialogParentResolver(() => getSafeDialogParentWindow());
  // V4 审计 P2：托盘菜单拓展——「检查更新」走用户主动检查链路（与设置页
  // 按钮同口径：错误经 updater:error 广播显性化，dev 未打包时静默 no-op）；
  // 「打开日志文件夹」与 IPC history:open-log-folder 共用同一实现，托盘态
  // 无 UI 可承载失败反馈，只落日志。
  // TR-05：托盘菜单没有可展示检查结果的界面——走 dialog 版入口（无更新/有新
  // 版本/dev·安装形态不支持/检查失败四态都有可见反馈；不依赖系统通知可用性）。
  trayManager.onCheckForUpdate = () => { void checkForUpdatesFromTray(); };
  trayManager.onOpenLogFolder = () => {
    void openTaskLogFolder().then((res) => {
      if (!res.ok) log.warn(`tray: open log folder failed: ${res.error ?? 'unknown'}`);
    });
  };
  trayManager.onToggleAutoLaunch = async (enable) => {
    // DEV-AUTOLAUNCH：setAutoLaunchEnabled 返回是否真正生效——开发模式拒绝
    // 写入且返回 false，此时**不能**把 autoStart 存成 true，否则托盘/设置页
    // 会误显示「已开启」而系统层其实没有自启项（且历史残留已被清理）。
    const applied = await setAutoLaunchEnabled(enable);
    if (applied) configStore.save({ autoStart: enable });
    // TR-03：无论成败都回读 OS 真值重建菜单——勾选态必须与系统登录项一致，
    // 不能拿 config.autoStart（期望值）冒充。
    await trayManager.refreshAutoLaunch();
    // 菜单项在点击时已被 Electron 就地翻转（失败时缓存值未变不会触发上面的
    // onChange 重建），这里无条件重建一次，用 OS 真值覆盖视觉勾选。
    trayManager.rebuildMenu();
  };
  // T3：托盘上的运行时下载入口。取消是真中断（AbortSignal 一路到 fetch/reader，
  // downloader 保证删临时文件、不碰既有可用版本）；重试绕过冷却（用户点了就该真试）。
  trayManager.onCancelRuntimeDownload = () => {
    const cancelled = getRuntimeProvisioner().cancel(PROVISIONED_RUNTIME);
    if (!cancelled) log.info(`[runtime] ${PROVISIONED_RUNTIME} 没有在飞下载，取消请求忽略`);
  };
  trayManager.onRetryRuntimeDownload = () => {
    void getRuntimeProvisioner()
      .retry(PROVISIONED_RUNTIME)
      .catch((err) => {
        log.warn(`[runtime] retry failed: ${err instanceof Error ? err.message : String(err)}`);
      });
  };

  // TR-03：托盘勾选读 OS 真值，与设置页 `autolaunch:get` 同源；
  // config.autoStart 只作为期望值（写入成功后落盘），不参与渲染。
  trayManager.queryAutoLaunch = () => getAutoLaunchEnabled();
  // i18n-DESK-01：托盘语言跟随设置页的 uiLanguage 设置（每次重建菜单实时读，
  // 保存后 ipc-handlers 的 finalizeConfigSave 会 rebuildMenu → 当场切换）。
  // `?? UI_LANGUAGE_DEFAULT` 兜的是"键缺失/被清空"——默认中文（产品要求）。
  trayManager.getUiLanguage = () => savedUiLanguage();
  // TR-07 关闭教育也跟随设置页界面语言（与 tray/notifier 同先例）。
  windowManager.getUiLanguage = () => savedUiLanguage();

  // 执行器状态变化 → 同步托盘图标 + 系统通知（DSK-04：仅 offline 转移报）
  executorProcess.setStatusCallback((status) => {
    trayManager.setStatus(status);
    notifier.onExecutorStatus(status);
    if (status === 'stopped') {
      powerHold.setHold('executor-running-tasks', false);
    }
    refreshRunningCount();
  });

  // 心跳结果 → 同步执行器进程状态机（TR-09：getStatus / executor:status-change /
  // 托盘 / 通知一次收敛）。不直接调 tray/notifier：ExecutorProcess.notifyStatus
  // 会经上面的 setStatusCallback 统一更新，避免两套回调重复弹通知。
  heartbeat.setCallback((status) => {
    executorProcess.applyHeartbeatStatus(status);
  });

  // 托盘入口（阶段 A）：与状态页「打开工作台」同一条安全启动链。
  trayManager.onOpenWorkbench = () => {
    try {
      createWorkbenchWindow({
        getWorkbenchUrl: () => configStore.get('adminApiUrl'),
        log,
        getTheme: () => resolveStoredTheme(configStore.get('theme'), nativeTheme.shouldUseDarkColors),
      });
    } catch (err) {
      log.error(`[workbench] open failed (tray): ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // 初始化托盘
  trayManager.init();

  // DSK-04：系统通知初始化——开关读配置；点击通知按类型路由（C-03：任务
  // 终态通知开历史窗、离线等状态类通知切状态页）；轮询 workDir/meta 捕获
  // 任务终态（executor-node writeExecMeta 落盘）。
  // TR-02：status 类通知（更新可用 / 执行器离线）点击必须切到状态监控 Tab，
  // 不能只 focus——用户停在工作台/历史页时看不到更新横幅与状态卡。
  notifier.onOpenStatusCallback = () => windowManager.openStatusTab();
  notifier.onOpenHistoryCallback = (payload) => windowManager.openHistory(payload);
  // R5：本地会话待审批 → 系统通知；点击回到主窗工作台 Tab（不是只聚焦窗口）。
  notifier.onOpenWorkbenchCallback = () => windowManager.openWorkbenchTab();
  // R24：紧随其后接入会话定位回调（同一字段覆盖；旧无参赋值保留为接线锚点）。
  notifier.onOpenWorkbenchCallback = (payload) => {
    const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : '';
    windowManager.openWorkbenchTab(sessionId || undefined);
  };
  setLocalSessionAttentionHandler((e) => notifier.notifyLocalSessionAttention(e));
  // C1（Wave 22）：员工待办角标 + 员工会话本地通知。主进程 30s 轮询
  // inbox/counts + approvals/pending，按本地员工会话目录求交后只推计数；
  // 通知文案只带员工名 + 通用动作（不含正文）。点击通知聚焦主窗。
  // C2（Wave 30）：点击通知带上会话 id → 主窗员工 Tab 并定位该会话；
  // 无 sessionId 时按 undefined 传递，行为与旧的无参调用一致（只切 Tab）。
  notifier.onOpenEmployeeCallback = (payload) => {
    const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : '';
    windowManager.openEmployeeTab(sessionId || undefined);
  };
  const employeeAttention = startEmployeeAttentionPolling({
    notify: (notice) => notifier.notifyEmployeeAttention(notice),
    isNotificationAllowed: () => !notifier.isSuppressed(),
  });
  // C11（Wave 29）：同一份 attention 视图驱动托盘「数字员工」段——数值不变时
  // tray 侧判据不发重建（见 tray-employee.ts 的 shouldRebuildEmployeeTray）。
  employeeAttention.subscribe((view) => trayManager.setEmployeeAttention(view));
  // F-27（UIUX 审计 2026-10-25）：通知文案随设置页 uiLanguage 走（同托盘
  // getUiLanguage 的注入先例——每次构造通知实时读，保存语言后无需重启）。
  notifier.getUiLanguage = () => savedUiLanguage();
  // V4 审计 P2：更新可用 → 系统通知。updater 的 update-available 广播只达
  // 已打开的窗口，状态窗关着时用户永远看不到；经回调注入补一条系统通知
  // （同版本去重在 updater 侧，见 updater.ts lastNotifiedUpdateVersion）。
  setUpdateAvailableNotifier((version, previouslyDownloaded) =>
    notifier.notifyUpdate(version, previouslyDownloaded));
  notifier.setEnabled(configStore.get('notifyEnabled'));
  notifier.setQuietHours({
    enabled: configStore.get('notifyQuietHoursEnabled') === true,
    start: String(configStore.get('notifyQuietStart') ?? '22:00'),
    end: String(configStore.get('notifyQuietEnd') ?? '08:00'),
  });
  const workDir = configStore.get('workDir');
  notifier.startMetaPolling(workDir ? path.join(workDir, 'meta') : null);
  historyWatcher.start(metaDirFor(workDir));
  refreshRunningCount();

  // 注册所有 IPC handlers
  registerIpcHandlers();
  // Wave 55 DESKTOP-2：本地 Agent 会话终态通知 quit-guard 优雅排空检查（在 whenReady 后订阅，不提前构造 defaultService）。
  localAgentService.subscribe((event) => {
    if (
      event.type === 'done'
      || event.type === 'error'
      || (event.type === 'status' && event.session.status !== 'running' && event.session.status !== 'queued')
    ) {
      quitGuard.notifyWorkDrained();
    }
  });
  // W42 DESK-1：Spotlight 式快捷提问窗（4 条 acfConsole:quickAsk* 通道 + 预创建隐藏窗口）。
  registerQuickAskIpc();
  // W42 DESK-3：本机文件夹 → 知识库同步（watcher + 去抖对账；启动失败不阻断主流程）。
  void startKbFolderSync().catch((err: unknown) => {
    log.warn(`kb-folder-sync start failed: ${err instanceof Error ? err.message : String(err)}`);
  });
  // Wave 55 DESKTOP-3：恢复持久化的本地文件监听触发规则（失败不阻断主流程）。
  try {
    const triggerRulesPath = path.join(app.getPath('userData'), 'file-watch-triggers.json');
    const savedTriggers = loadPersistedFileWatchRules(triggerRulesPath);
    if (savedTriggers.length > 0) {
      const summary = fileWatchTriggerManager.syncRules(savedTriggers);
      log.info(
        `[file-triggers] restored ${summary.activeCount} active / ${summary.totalCount} total rule(s)`,
      );
    }
  } catch (err: unknown) {
    log.warn(`file-triggers restore failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  // 阶段 A（ADR-044）：独立工作台的窄 channel 面，独立于四页注册链；
  // ipc-handlers.ts 是棘轮文件，新增段放在 workbench-ipc.ts（既有 handler 零改动）。
  registerWorkbenchIpcHandlers({
    getAdminApiUrl: () => configStore.get('adminApiUrl'),
    getPersonalNode: () => configStore.getPersonalNode(),
    getUiLanguage: savedUiLanguage,
    log,
    getDesktopContext: () => {
      const cfg = configStore.getAll();
      return {
        executorName: cfg.executorName,
        agentEnabled: cfg.agentEnabled === true,
        platformConfigured: typeof cfg.adminApiUrl === 'string' && cfg.adminApiUrl.trim() !== '',
      };
    },
    cancelAgentAssignment: (assignmentId) => {
      const host = agentHost;
      return host !== null && host.cancel(assignmentId);
    },
    pickLocalFiles: async () => {
      const { dialog } = await import('electron');
      const result = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] });
      return result.canceled ? [] : readLocalFileSelection(result.filePaths);
    },
    getRecentAgentEvents: () => recentAgentEvents.slice(-WORKBENCH_EVENT_REPLAY_MAX),
  });

  // 工作台安全启动入口（四页 renderer 专属）：sender 闸按 renderer index/dev
  // server 收窄，四页调用只能打开**独立 partition**的工作台窗口，拿不到任何
  // 凭据或 worker 句柄。工作台页面自己不能调这个 channel。
  const guardedIpc = createGuardedIpcMain(electronIpcMain, {
    policy: () => ({
      devServerUrl: process.env.VITE_DEV_SERVER_URL ?? null,
      rendererIndexPath: resolveRendererIndex(),
    }),
    log,
  });
  guardedIpc.handle('workbench:open', (event) => {
    if (isWorkbenchSender(event.sender)) throw new Error('workbench:open: sender not allowed');
    try {
      createWorkbenchWindow({
        getWorkbenchUrl: () => configStore.get('adminApiUrl'),
        log,
        getTheme: () => resolveStoredTheme(configStore.get('theme'), nativeTheme.shouldUseDarkColors),
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // DSK-03：自动更新仅生产包启用（dev 下 electron-updater 无 app-update.yml
  // 会报错；且开发期不应触发升级流程）。initUpdater 内部延迟 30s 检查、
  // 失败静默，见 src/main/updater.ts。
  if (app.isPackaged) {
    initUpdater();
  } else {
    log.info('updater: skipped in unpackaged dev run');
  }

  // B-2：休眠唤醒——心跳迟滞的「距上次成功 >90s」判据锚在 lastSuccessAt 上，
  // 跨休眠陈旧后，唤醒首轮探针失败即弹「执行器离线」（全仓此前无任何
  // powerMonitor resume 处理）。唤醒时把 HeartbeatMonitor 双通道与
  // ExecutorProcess 双通道（admin 状态 / liveness）的迟滞锚点全部重置为
  // 「未判定」态并立即补探一轮——重置后首轮失败只推进计数，不再判死。
  powerMonitor.on('resume', () => {
    log.info('powerMonitor: resume — resetting offline hysteresis anchors (B-2)');
    try {
      heartbeat.resetForResume();
      executorProcess.resetHysteresisForResume();
    } catch (err) {
      // 重置失败绝不能变成第二个崩溃源（兜底链上不叠新险）
      log.warn(`resume reset failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    // C1：唤醒后本机节点立即补一次心跳（休眠期间服务端看到的是离线态）。
    personalNodeManager.resume('resume');
  });

  // C1（R361）：锁屏 / 休眠 → 主动下线并暂停心跳；解锁 → 立即恢复。
  // 锁屏时用户不在场，服务端不应继续认为这台设备的员工节点可用。
  powerMonitor.on('lock-screen', () => {
    log.info('powerMonitor: lock-screen — personal node offline');
    void personalNodeManager.suspend('lock-screen').catch((err: unknown) => {
      log.warn(`personal-node suspend failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  });
  powerMonitor.on('unlock-screen', () => {
    log.info('powerMonitor: unlock-screen — personal node resume');
    personalNodeManager.resume('unlock-screen');
  });
  powerMonitor.on('suspend', () => {
    log.info('powerMonitor: suspend — personal node offline');
    void personalNodeManager.suspend('suspend').catch((err: unknown) => {
      log.warn(`personal-node suspend failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  });

  // B-13：启动后触发一次 releases 保留期清扫（另一次触发在部署成功的日志
  // 钩子上，见下方 onDeploySwitch 接线）。清扫内部对执行器不可达/状态未知
  // 一律保守跳过，且失败只落日志——绝不影响启动主链。
  executorProcess.onDeploySwitch = () => {
    void sweepReleasesWithCurrentConfig();
  };
  void sweepReleasesWithCurrentConfig();

  const cfg = configStore.getAll();
  // C1：有可恢复的登录态就注册本机 personal 节点并开始心跳（无会话则静默转
  // unauthenticated，不打扰首启流程）。失败只影响节点状态卡，不阻塞窗口。
  void personalNodeManager.start();
  // ONE-LINE-START：全新 userData 默认开主窗并停在 workbench tab；只有显式
  // ACF_FORCE_WIZARD=1 才复现「首启必须连平台」的旧流程（E2E 兼容开关）。
  const startupMode = startupWindowMode(cfg.configured, process.env.ACF_FORCE_WIZARD === '1');
  if (startupMode !== 'status') {
    if (startupMode === 'wizard') windowManager.openWizard();
    else windowManager.focusOrOpenStatus();
  } else if (cfg.autoStartExecutor) {
    // 已配置且设置了自动启动
    // B-1：同托盘路径——启动期故障（端口被占等）必须在此接住，不能把
    // rejection 漏给全局兜底（那会在开机自启场景直接退出应用）。
    try {
      await executorProcess.start(cfg);
    } catch (err) {
      log.error(`Executor auto-start failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    // EXP-03（本轮体验审查）：此前写 `heartbeat.start(cfg.executorPort)`
    // ——漏了 adminApiUrl，于是**开机自启这条最常见的路径上**中台直达探针
    // 静默失效（VPN 断裂时托盘仍显示"在线"）。改走 ipc-handlers 的
    // startHeartbeat()，它是全仓唯一的心跳启动入口，端口与 adminApiUrl
    // 同源读取，不会再出现"某个调用点少传一个参数"。
    // B-1：即便 start 失败也照常启动心跳探针——它对未监听端口只会累计
    // 失败计数（迟滞口径下不会误报），等用户修好配置/端口后能自动恢复。
    startHeartbeat();
  }

  // R31：系统深链只消费一次（macOS open-url 早到缓存优先，其次冷启动 argv）。
  const startupDeepLink = pendingOpenUrl ?? deepLinkFromArgv(process.argv);
  pendingOpenUrl = null;
  if (startupDeepLink) routeDeepLink(startupDeepLink);

  // 阶段 A（ADR-044）：独立工作台窗口——只在 --workbench 时**追加**开启，
  // 上面的四页启动分支一行未改。中台地址缺失/非法时只落错误日志，
  // 托盘 / 执行器 / 心跳主链照常运行（绝不因为工作台窗口把应用带崩）。
  if (workbenchMode) {
    try {
      createWorkbenchWindow({
        getWorkbenchUrl: () => configStore.get('adminApiUrl'),
        log,
        getTheme: () => resolveStoredTheme(configStore.get('theme'), nativeTheme.shouldUseDarkColors),
      });
    } catch (err) {
      log.error(`[workbench] open failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // P7b：Agent 托管（agentEnabled=true 且配置齐全时开始轮询 agent-collab）
  // F-31（UIUX 审计）：托盘 Agent 快照的 2s 轮询改为**随托管启停**（见
  // setTrayAgentStatusPolling）——Agent 功能关闭时常驻空转纯耗电；快照刷新
  // 的其余驱动（配置保存 / worker onStats 回调）均不走该定时器。
  // P7c：Agent 处理一单可能持续数分钟，托盘需要在工作态变化时及时更新。
  // 状态快照是本地内存读取；未变化时 TrayManager 不重建菜单。
  syncAgentHostWithConfig();
});

/**
 * F-31（UIUX 审计）：托盘 Agent 快照 2s 轮询的惰性启停。
 *
 * 只在 Agent 托管**活跃**（agentEnabled 且配置齐全、agentTimer 在转）时运转：
 * syncAgentHostWithConfig 的启用分支拉起、停用分支掐掉。快照在 Agent 关闭时
 * 不会自行变化——配置保存 / worker 状态回调（onStats）两条路径都会直接调
 * refreshTrayAgentStatus()，不走本定时器；托盘侧展示由这两条保证新鲜。
 */
let trayAgentStatusTimer: NodeJS.Timeout | null = null;

function setTrayAgentStatusPolling(active: boolean): void {
  if (active && trayAgentStatusTimer === null) {
    trayAgentStatusTimer = setInterval(refreshTrayAgentStatus, 2_000);
    trayAgentStatusTimer.unref?.();
  } else if (!active && trayAgentStatusTimer !== null) {
    clearInterval(trayAgentStatusTimer);
    trayAgentStatusTimer = null;
  }
}

// DSK-04：配置保存后热同步通知开关与 meta 轮询目录（workDir 可能被改）。
// 由 ipc-handlers 的 config:save 面调用，避免 ipc-handlers 反向 import index
// 之外的模块知识。
export function syncNotifierWithConfig(): void {
  notifier.setEnabled(configStore.get('notifyEnabled'));
  notifier.setQuietHours({
    enabled: configStore.get('notifyQuietHoursEnabled') === true,
    start: String(configStore.get('notifyQuietStart') ?? '22:00'),
    end: String(configStore.get('notifyQuietEnd') ?? '08:00'),
  });
  const workDir = configStore.get('workDir');
  notifier.startMetaPolling(workDir ? path.join(workDir, 'meta') : null);
  historyWatcher.start(metaDirFor(workDir));
  refreshRunningCount();
}

// ── P7b：Agent 托管接线（agent-collab 轮询循环）────────────────────────
// N-06①：托管本体已拆为独立子进程（07 §4.2 完整形态，见 agent-worker/）。
// 本文件保留：轮询定时器驱动 tick、配置热同步推送、身份状态机与托盘快照。

const AGENT_POLL_INTERVAL_MS = 30_000;
let agentHost: AgentWorkerHandle | null = null;
let agentHostIdentity: string | null = null;
let agentHostReady: Promise<void> = Promise.resolve();
let agentTickPromise: Promise<unknown> | null = null;
/** Agent 实时事件的有界回放缓冲（工作台打开时补历史）。 */
const recentAgentEvents: AgentLiveEvent[] = [];
// B：连续 defer 计数——agentHostTransition 用它封顶（MAX_AGENT_HOST_DEFERS），
// 超限即强制重建，防「tick 一直不结束 ⇒ 身份替换永久 defer ⇒ 旧身份继续收单」。
let agentHostDeferStreak = 0;
let agentTimer: NodeJS.Timeout | null = null;
let lastAgentStatusRefreshError: string | null = null;

// ─── T3：运行时按需下载（playwright 浏览器）──────────────────────────────
//
// 设计要点见 runtime-provisioner.ts 的头注；这里只做「主进程接线」四件事：
//   ① 提供清单落点与下载落点（<userData>/runtime/playwright）；
//   ② 把 ensure 挂在 agent 托管活跃时（并发去重、冷却、取消全在 provisioner 里）；
//   ③ 下载成功后把新的 spawn env 交给 worker（重启一次，见 restartWhenIdle）；
//   ④ 状态推给托盘（下载中 x% / 就绪 / 失败原因 + 取消/重试入口）。
const PROVISIONED_RUNTIME = 'playwright';
let runtimeProvisioner: RuntimeProvisioner | null = null;
/** worker 是否已按「下载后」的 spawn env 重启过（避免每轮 tick 都重启）。 */
let agentBrowserEnvApplied = false;

/** Electron 运行时值的单一取用点（同 syncAgentHostWithConfig 的 pathInput）。 */
function agentPathInput(): AgentWorkerPathInput {
  return {
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
  };
}

/**
 * 运行时清单落点：打包态在 resources 根（electron-builder 的 extraResources 约定），
 * dev 态在 app 的 resources/ 下（与 agent-worker / uv 的落点纪律一致）。
 *
 * 清单**缺失不是崩溃面**：provisioner 会返回 reason=config 并把原因推给托盘，
 * 用户看到的是「清单不可读」而不是一个永远停在「未下载」的菜单项。
 */
function runtimeManifestPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'runtime-manifest.json')
    : path.join(app.getAppPath(), 'resources', 'runtime-manifest.json');
}

/**
 * 下载落点的 **registry 根**：<userData>/runtime/playwright。
 *
 * runtime-downloader 的落点是 <userData>/runtime/<runtime>/<revision>/<file>，
 * playwright 的 PLAYWRIGHT_BROWSERS_PATH 要的正是 revision 的**上级**，故取 dirname。
 * 未就绪时返回 null（spawn env 不注入该键，能力如实不可用）。
 */
function provisionedBrowsersRoot(): string | null {
  const readyDir = runtimeProvisioner?.readyDir(PROVISIONED_RUNTIME) ?? null;
  return readyDir === null ? null : path.dirname(readyDir);
}

/** 懒建单例：app.getPath 只能在 app 就绪后取，且下载器不该在模块加载期构造。 */
export function getRuntimeProvisioner(): RuntimeProvisioner {
  if (runtimeProvisioner === null) {
    runtimeProvisioner = new RuntimeProvisioner({
      userDataDir: app.getPath('userData'),
      manifestPath: runtimeManifestPath(),
      log: (level, message) => {
        // 直接复用 electron-log 的三档：运行时下载的失败必须能在日志里定位
        // （托盘只放一行摘要，长原因在日志里）。
        log[level](message);
      },
      onSnapshot: (snapshot) => {
        try {
          trayManager.setRuntimeStatus(snapshot);
        } catch (err) {
          log.warn(`[runtime] tray update failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (snapshot.status === 'ready') queueAgentBrowserEnvApply();
      },
    });
  }
  return runtimeProvisioner;
}

/** 当前 spawn env 能否解析出浏览器目录（随包 or 已下载）。 */
function agentBrowsersAvailable(): boolean {
  return resolveAgentBrowsersPath({
    ...agentPathInput(),
    provisionedBrowsersRoot: provisionedBrowsersRoot(),
  }) !== null;
}

/**
 * 需要时触发按需下载（幂等：并发/冷却/在飞去重都在 provisioner 里）。
 *
 * 触发条件是**打包态 + agent 托管活跃 + 当前解析不到浏览器目录**：
 *   · dev 态永不下载（沿用 playwright 默认缓存，与开发期 install 行为一致）；
 *   · 已随包分发（ACF_BUNDLE_PLAYWRIGHT=1 的旧形态）时不下载，那是回滚路径；
 *   · 不 await——96 MB 级下载绝不能阻塞托盘/窗口/执行器主链。
 */
function ensureAgentBrowserRuntime(): void {
  if (!app.isPackaged) return;
  if (agentBrowsersAvailable()) return;
  const cfg = configStore.getAll();
  if (!(cfg.agentEnabled && cfg.adminApiUrl && cfg.workDir)) return;
  void getRuntimeProvisioner()
    .ensure(PROVISIONED_RUNTIME, 'auto')
    .then((outcome) => {
      if (!outcome.ok) {
        // 具体原因已由 provisioner 记入日志并推给托盘；这里只补一条「本路径」的上下文。
        log.warn(`[runtime] ${PROVISIONED_RUNTIME} 暂不可用（${outcome.reason}），能力保持如实降级`);
      }
    })
    .catch((err) => {
      log.warn(`[runtime] ensure failed: ${err instanceof Error ? err.message : String(err)}`);
    });
}

/**
 * 下载成功后让 worker 以新的 spawn env 重启一次。
 *
 * 三条护栏：
 *   · 有在跑指派（stats.working）→ 不动，由下一轮 tick 再试（晚几十秒生效，
 *     远好于把用户的指派掐掉）；
 *   · tick 在飞（agentTickPromise）→ 不动，避免与单飞行链抢 stdin；
 *   · 只做一次（agentBrowserEnvApplied）；失败则复位，等下一轮重试。
 */
function queueAgentBrowserEnvApply(): void {
  if (agentBrowserEnvApplied) return;
  if (provisionedBrowsersRoot() === null) return;
  const host = agentHost;
  if (!host || agentTickPromise) return;
  if (host.stats.working) return;
  agentBrowserEnvApplied = true;
  agentHostReady = agentHostReady
    .then(async () => {
      if (host !== agentHost) return;
      const restarted = await host.restartWhenIdle();
      if (!restarted) {
        agentBrowserEnvApplied = false;
        return;
      }
      log.info('[runtime] playwright 就绪，worker 已按新的 PLAYWRIGHT_BROWSERS_PATH 重启');
      refreshTrayAgentStatus();
    })
    .catch((err) => {
      agentBrowserEnvApplied = false;
      log.warn(`[runtime] worker restart failed: ${err instanceof Error ? err.message : String(err)}`);
    });
}

function configuredAgentIdentity(cfg: ReturnType<typeof configStore.getAll>): string {
  return buildAgentHostIdentity({
    baseUrl: cfg.adminApiUrl,
    token: configStore.getDecryptedToken(),
    address: cfg.executorAddressPublic || `${cfg.executorHost}:${cfg.executorPort}`,
    workDir: cfg.workDir,
  });
}

/**
 * worker 的托管配置快照。等效旧 AgentHostDeps.getConfig 的实时读数——
 * 身份失配（workDir/地址/token 变更后未重建）一律视为关闭，防旧 worker
 * 用旧身份继续收单。executorToken 在这里解密为明文（CollabClient 的
 * Bearer，ADR-012 信封不落协议面之外）。
 */
function buildAgentHostConfig(cfg: ReturnType<typeof configStore.getAll>, boundIdentity: string | null): AgentHostConfig {
  return {
    agentEnabled: cfg.agentEnabled === true && boundIdentity !== null && configuredAgentIdentity(cfg) === boundIdentity,
    adminApiUrl: cfg.adminApiUrl,
    executorToken: configStore.getDecryptedToken(),
    agent: {
      preset: cfg.agentPermissionProfile,
      codeExecution: cfg.agentCodeExecution,
      sandboxBackend: cfg.agentSandboxBackend,
      hostAccess: cfg.agentHostAccess,
      taskExecution: cfg.agentTaskExecution,
      allowedApps: cfg.agentAllowedApps,
      allowedDomains: cfg.agentAllowedDomains,
    },
  };
}

function queueAgentWithdrawal(host: AgentWorkerHandle): void {
  agentHostReady = agentHostReady.then(() => host.disableAndStopAfterWork()).catch((err) => {
    log.warn(`[agent-host] capability withdrawal failed: ${err instanceof Error ? err.message : String(err)}`);
  });
}

/** 按当前配置重建/启停 agent-host（config:save 后与启动时各调一次）。 */
export function syncAgentHostWithConfig(): void {
  try {
    const cfg = configStore.getAll();
    if (cfg.agentEnabled && cfg.adminApiUrl && cfg.workDir) {
      const identity = configuredAgentIdentity(cfg);
      const transition = agentHostTransition(
        agentHostIdentity,
        identity,
        agentTickPromise !== null,
        agentHostDeferStreak,
      );
      if (transition === 'defer') {
        agentHostDeferStreak += 1;
        return;
      }
      agentHostDeferStreak = 0;
      if (transition === 'replace' && agentHost) {
        // 当前 tick 可能正在使用旧 Client/工作目录；等它结束再切换。
        queueAgentWithdrawal(agentHost);
        agentHost = null;
        agentHostIdentity = null;
        // 新 handle 还没按新 env 起过——把「已应用」标记复位，否则换身份后
        // 浏览器运行时不会被重新接上。
        agentBrowserEnvApplied = false;
      }
      if (!agentHost) {
        const boundIdentity = identity;
        const pathInput = agentPathInput();
        const handle = new AgentWorkerHandle({
          address: cfg.executorAddressPublic || `${cfg.executorHost}:${cfg.executorPort}`,
          workDir: cfg.workDir,
          config: buildAgentHostConfig(cfg, boundIdentity),
          entryPath: resolveAgentWorkerEntry(pathInput),
          // T3：函数形态——每次 spawn 现算，下载完成后重启即自然带上
          // PLAYWRIGHT_BROWSERS_PATH（对象形态会把它钉死在构造那一刻）。
          spawnEnv: () =>
            buildAgentWorkerSpawnEnv({
              ...pathInput,
              provisionedBrowsersRoot: provisionedBrowsersRoot(),
            }),
          log,
          onStats: () => refreshTrayAgentStatus(),
          onEvent: (event) => {
            recentAgentEvents.push(event);
            if (recentAgentEvents.length > WORKBENCH_EVENT_REPLAY_MAX) recentAgentEvents.shift();
            for (const win of BrowserWindow.getAllWindows()) {
              if (!win.isDestroyed()) win.webContents.send('agent:live-event', event);
            }
            const workbench = getWorkbenchWindow();
            if (workbench && !workbench.isDestroyed()) {
              workbench.webContents.send(WORKBENCH_EVENT_CHANNEL, event);
            }
          },
        });
        // spawn 不 await：worker 起不来不影响桌面主链，tick 自愈会重试
        handle.start().catch((err) => {
          log.warn(`[agent-host] worker spawn failed: ${err instanceof Error ? err.message : String(err)}`);
        });
        agentHost = handle;
        agentHostIdentity = identity;
        log.info('[agent-host] worker created (agentEnabled=true)');
      } else {
        // 同身份热更新：把最新配置快照推给 worker（档位/开关即时生效，
        // 等效旧 getConfig 的实时读数语义）
        agentHost.refreshConfig(buildAgentHostConfig(cfg, agentHostIdentity));
      }
      if (!agentTimer) {
        // host.tick 内部恒 0 等待：轮询节奏由本定时器驱动；处理指派是
        // 分钟级动作（LLM 循环），host 单飞行保证不并发
        agentTimer = setInterval(() => {
          syncAgentHostWithConfig();
          const host = agentHost;
          if (!agentTimer || !host || agentTickPromise) return;
          const ready = agentHostReady;
          agentTickPromise = ready.then(async () => {
            if (host === agentHost) await host.tick();
          }).catch((err) => {
            log.warn(`[agent-host] tick failed: ${err instanceof Error ? err.message : String(err)}`);
          }).finally(() => {
            agentTickPromise = null;
            syncAgentHostWithConfig();
          });
        }, AGENT_POLL_INTERVAL_MS);
        agentTimer.unref?.();
      }
      // F-31：托管活跃——托盘快照 2s 轮询随 agentTimer 一起运转。
      setTrayAgentStatusPolling(true);
      // T3：托管活跃 = 浏览器能力有实际用途 → 缺就按需下载（幂等 + 冷却 +
      // 在飞去重都在 provisioner 里，因此放在 tick 路径上也是安全的）。
      ensureAgentBrowserRuntime();
      // 已下载但 worker 还没按新 env 重启（上一轮在跑指派/被 tick 占用）→ 现在补。
      queueAgentBrowserEnvApply();
    } else {
      // 关闭开关 / 配置不全：停轮询。host 可在配置补全后按 identity 复用。
      if (agentTimer) {
        clearInterval(agentTimer);
        agentTimer = null;
      }
      // F-31：托管停转——托盘快照轮询一并停掉（快照仍由 finally 的即时刷新
      // 与配置保存路径保证新鲜）。
      setTrayAgentStatusPolling(false);
      // 当前指派仍在处理时由 host 延后到 finally 撤销；新指派立即停收。
      if (agentHost) queueAgentWithdrawal(agentHost);
    }
  } catch (err) {
    // Agent 托管绝不影响桌面主链（执行器子进程/心跳/托盘）——失败仅记日志
    log.warn(`[agent-host] sync failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    // 配置保存后立即反映在托盘，不等下一次状态轮询。
    refreshTrayAgentStatus();
  }
}

function refreshTrayAgentStatus(): void {
  try {
    trayManager.setAgentStatus(getAgentHostStatus());
    lastAgentStatusRefreshError = null;
  } catch (err) {
    // 配置损坏等异常不能影响执行器心跳或托盘主链；2 秒轮询也不能
    // 把同一错误反复刷进日志。
    const message = err instanceof Error ? err.message : String(err);
    if (message !== lastAgentStatusRefreshError) {
      log.warn(`[agent-host] status refresh failed: ${message}`);
      lastAgentStatusRefreshError = message;
    }
  }
}

/** IPC 面：Agent 托管的当前状态（设置页 Agent 组的状态行读它）。 */
export function getAgentHostStatus(): AgentStatusSnapshot {
  const cfg = configStore.getAll();
  return {
    enabled: cfg.agentEnabled === true,
    polling: agentTimer !== null,
    ...(agentHost?.stats ?? { working: false, lastAssignmentId: null, lastOutcome: null, processed: 0, lastEffectiveProfile: null }),
  };
}

/** IPC 面（UX-F8）：本机个人节点实时活动浮条一键中止正在运行的云端 Agent 指派。 */
export function cancelAgentHostAssignment(assignmentId?: string): boolean {
  const host = agentHost;
  return host !== null && host.cancel(assignmentId);
}
