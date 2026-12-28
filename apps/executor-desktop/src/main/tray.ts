import { Tray, Menu, nativeImage, app, BrowserWindow, dialog } from 'electron';
import * as path from 'path';
import { existsSync } from 'fs';
import { ExecutorStatus } from './executor-process';
import type { RuntimeProvisionSnapshot } from './runtime-provisioner';
import { agentActivityLabel, agentOutcomeLabel, agentStatusSignature, type AgentStatusSnapshot } from './agent-status-view';
import { TRAY_TEXTS, resolveTrayLocale, traySupportsClick, type TrayLocale, type TrayTexts } from './tray-texts';
import {
  employeeTrayMenuItems,
  shouldRebuildEmployeeTray,
  type EmployeeTrayView,
} from './tray-employee';
import { isTrayStopActive, trayStopGate } from './tray-stop-gate';
import { TrayAutoLaunchState } from './tray-autolaunch';
import { getWorkbenchWindow } from './workbench-window';
import { WORKBENCH_SETUP_TEXTS } from './close-tip-texts';
import type { NotifierFocusMode, NotifierFocusModeState } from './notifier';
import log from './logger';

function isQuickAskWindowUrl(win: BrowserWindow): boolean {
  try {
    const url = win.webContents?.getURL?.() ?? '';
    const idx = url.indexOf('#');
    if (idx < 0) return false;
    const hash = url.slice(idx);
    return hash === '#quick-ask' || hash.startsWith('#quick-ask?') || hash.startsWith('#quick-ask/');
  } catch {
    return false;
  }
}

function fallbackSafeDialogParent(): BrowserWindow | null {
  const usable = (win: BrowserWindow | null | undefined): win is BrowserWindow =>
    Boolean(win && !win.isDestroyed() && win.isVisible() && !isQuickAskWindowUrl(win));
  const focused = BrowserWindow.getFocusedWindow();
  if (usable(focused)) return focused;
  for (const win of BrowserWindow.getAllWindows()) {
    if (usable(win)) return win;
  }
  return null;
}

/**
 * T3：下载进度折成整百分点（null = 展示不了百分比）。
 *
 * 只在**整百分点**变化时重建菜单——Menu.buildFromTemplate + setContextMenu
 * 是原生调用，按块（每 64 KB）重建会让菜单闪烁并白耗主线程。
 */
function runtimePercent(snapshot: RuntimeProvisionSnapshot): number | null {
  if (snapshot.status === 'ready') return 100;
  if (snapshot.status !== 'downloading') return null;
  if (typeof snapshot.total !== 'number' || snapshot.total <= 0) return null;
  const pct = Math.floor((snapshot.received / snapshot.total) * 100);
  return Math.min(100, Math.max(0, pct));
}

/** 菜单项单行展示上限：原生菜单不做换行，长原因会撑爆整列。 */
const TRAY_RUNTIME_MESSAGE_MAX = 64;

function truncateRuntimeMessage(message: string): string {
  const text = message.trim();
  if (text.length <= TRAY_RUNTIME_MESSAGE_MAX) return text;
  return text.slice(0, TRAY_RUNTIME_MESSAGE_MAX - 1) + '…';
}

export class TrayManager {
  private tray: Tray | null = null;
  private currentStatus: ExecutorStatus = 'stopped';
  /** 运行中任务数（来自 meta 目录扫描，0 = 不展示活动行）。 */
  private runningCount = 0;
  /**
   * W31-C1：执行器 /token 409 冲突三态（true / false / null=未上报）。
   * 只进 tooltip 的追加句，**不改**在线/离线状态段（冲突期间心跳是成功的）。
   */
  private registrationConflict: boolean | null = null;
  private agentStatus: AgentStatusSnapshot = {
    enabled: false,
    polling: false,
    working: false,
    lastAssignmentId: null,
    lastOutcome: null,
    processed: 0,
    lastEffectiveProfile: null,
  };

  /**
   * T3：按需下载的运行时的最新状态（null = 本进程还没触发过下载，菜单不出现该段）。
   *
   * 只存快照、不做判断：状态机在 runtime-provisioner，托盘只负责把
   * 「下载中 x%／已就绪／失败原因」如实显示出来，并把取消/重试两个用户动作
   * 转交给注入的回调（同 onCheckForUpdate 的形态）。
   */
  private runtimeStatus: RuntimeProvisionSnapshot | null = null;

  /**
   * C11（Wave 29）：数字员工待办视图（`acf-console` 的 attention 轮询推送）。
   *
   * null = 视图还没到（托盘菜单显示占位 `—`，**不显示 0**）。本层只存值 + 渲染，
   * 业务语义（求交 / 降级 / 通知）全在 employee-attention.ts，托盘不改它。
   */
  private employeeAttention: EmployeeTrayView | null = null;
  /** R9 #4：主进程专注/勿扰模式快照（签名未变不重建，保零闪烁）。 */
  private focusMode: NotifierFocusMode = 'all';
  private focusUntilMs: number | null = null;

  // 这些回调由 index.ts 注入，避免循环引用
  onStart: (() => Promise<void>) | null = null;
  onStop: (() => Promise<void>) | null = null;
  /** P1-TRAY-STOP：active 时的原生二次确认，由 index.ts 与 stop 入口同处注入。 */
  confirmStop: (() => Promise<boolean>) | null = null;
  onOpenStatus: (() => void) | null = null;
  /** 阶段 A（ADR-044）：打开独立工作台窗口（由 index.ts 注入）。 */
  onOpenWorkbench: (() => void | Promise<void>) | null = null;
  onOpenConfig: (() => void) | null = null;
  onOpenHistory: (() => void) | null = null;
  onOpenApps: (() => void) | null = null;
  /**
   * C11（Wave 29）：托盘「打开数字员工」——由 index.ts 注入
   * `windowManager.openEmployeeTab()`（**只调用，不改 window-manager**）。
   */
  onOpenEmployeeTab: (() => void) | null = null;
  /** R9 #4：托盘「快捷提问...」——由 index.ts 注入 toggleQuickAskWindow()。 */
  onOpenQuickAsk: (() => void) | null = null;
  /** R9 #4：托盘「勿扰模式（30 分钟）/ 关闭」切换回调（由 index.ts 注入 Notifier 同步）。 */
  onToggleFocusMode: ((enableDnd30m: boolean) => Promise<void> | void) | null = null;
  /** P1 #7：安全可见对话框父窗解析（排除隐藏 frameless quickAskWindow），由 index.ts 注入。 */
  getDialogParent: (() => BrowserWindow | null) | null = null;
  // V4 审计 P2：托盘菜单拓展——「检查更新」（updater 用户主动检查链路）与
  // 「打开日志文件夹」（ipc-handlers openTaskLogFolder，与 history:open-log-folder
  // 同一实现）；逻辑在各自模块，这里只注入回调。
  onCheckForUpdate: (() => Promise<void> | void) | null = null;
  /** T3：取消在飞的运行时下载（下载中才出现的菜单项）。 */
  onCancelRuntimeDownload: (() => void) | null = null;
  /** T3：手动重试运行时下载（失败/已取消且可重试时出现）。 */
  onRetryRuntimeDownload: (() => void) | null = null;
  onOpenLogFolder: (() => Promise<void> | void) | null = null;
  onToggleAutoLaunch: ((enable: boolean) => Promise<void>) | null = null;
  /**
   * TR-03：OS 登录项真值查询（由 index.ts 注入 `getAutoLaunchEnabled`，
   * 与设置页 `autolaunch:get` 同源）。`config.autoStart` 只是期望值，不参与
   * 勾选态渲染。查询是异步的：每次菜单重建触发一次，结果回填后按需重建。
   */
  queryAutoLaunch: (() => Promise<boolean>) | null = null;
  /**
   * i18n-DESK-01：已落盘的界面语言设置（uiLanguage）读取回调，由 index.ts 注入
   * （同 queryAutoLaunch 的注入方式——tray.ts 不能 import index.ts 的 configStore
   * 单例，那是循环引用；也不该自己 new 一个 ConfigStore，那会读第二份存储句柄）。
   * 返回 undefined 时回落系统语言自动判定（同改动前行为）。
   */
  getUiLanguage: (() => string | undefined) | null = null;

  // V4 审计 P3：启停项在飞互斥——托盘菜单可快速连点，而 start/stop 是秒级
  // 异步动作（spawn/kill 子进程 + 40s 停机超时链），重复触发会叠加竞态
  // （快速双击 = 两次 start()）。在飞期间忽略新点击；菜单项 enabled 由
  // rebuildMenu 按 currentStatus 刷新，是另一道兜底。只在点击回调入口做
  // 互斥，不动 menu 重建路径（保守口径，见清单约束）。
  private startStopInFlight = false;

  /** TR-03：托盘勾选态缓存（OS 真值），见 tray-autolaunch.ts。 */
  private autoLaunchState: TrayAutoLaunchState | null = null;

  /** TR-06：工作台回落提示在飞互斥（托盘菜单可连点，不叠加原生对话框）。 */
  private workbenchFallbackInFlight = false;

  /** B7 / P1-TRAY-STOP：启停点击在飞互斥 + 托盘 stop 的 active 二次确认。 */
  private runStartStop(kind: 'start' | 'stop'): void {
    if (this.startStopInFlight) return;
    const cb = kind === 'start' ? this.onStart : this.onStop;
    if (!cb) return;
    const gate = kind === 'stop'
      ? trayStopGate(this.currentStatus, { inFlight: this.startStopInFlight })
      : null;
    this.startStopInFlight = true;
    void (async () => {
      try {
        if (gate === 'confirm') {
          let confirmed = false;
          try {
            confirmed = (await this.confirmStop?.()) ?? false;
          } catch (err) {
            log.warn(`tray stop confirm failed: ${err instanceof Error ? err.message : String(err)}`);
          }
          // 确认取消 / 确认通道故障一律不落 stop；inFlight 在 confirmed 分支
          // 之后判定，二次确认期间持有的互斥标志不会把确认结果误吞。
          if (trayStopGate(this.currentStatus, { inFlight: this.startStopInFlight, confirmed }) !== 'stop') return;
        }
        await cb();
      } catch (err) {
        log.warn(`tray ${kind} failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        this.startStopInFlight = false;
      }
    })();
  }

  /**
   * 当前 locale。i18n-DESK-01：**先看用户在设置页选的语言**（uiLanguage，
   * index.ts 注入的读取回调），'auto'/未设置时才回落 app.getLocale() 的
   * `en*` 判定。每次 rebuildMenu / updateTooltip 都重新判定——保存语言设置后
   * 菜单当场切换，托盘不需要重启应用。
   */
  private locale(): TrayLocale {
    return resolveTrayLocale(() => app.getLocale(), this.getUiLanguage?.());
  }

  /** 当前 locale 对应的文案表（同一轮渲染共用一个 locale，杜绝混语）。 */
  private texts(locale: TrayLocale = this.locale()): TrayTexts {
    return TRAY_TEXTS[locale];
  }

  /**
   * TR-06：托盘「打开工作台...」入口。
   *
   * `createWorkbenchWindow` 在 `adminApiUrl` 缺失/非法时会同步抛明确错误，
   * 而 index.ts 注入的回调把异常收敛为日志（历史行为）。因此这里用
   * `getWorkbenchWindow()` 做**真实结果探测**：点击后仍没有工作台窗口 =
   * 本次点击没有任何用户可见结果，必须回落到配置入口。
   *
   * 回落不直接 new 向导：index.ts 注入的 `onOpenConfig` 已按
   * `setupEntryMode` 选择「首次配置向导 / 已连接配置页」，且 `openWizard()`
   * 自身幂等（已开则只聚焦），多次点击不会弹重复向导。
   */
  private async openWorkbench(): Promise<void> {
    try {
      await this.onOpenWorkbench?.();
    } catch (err) {
      log.warn(`open workbench from tray failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    const win = getWorkbenchWindow();
    if (win && !win.isDestroyed()) return;
    void this.promptWorkbenchSetup();
  }

  /** TR-06 回落：原生双语提示「请先配置中台地址」，确认后跳配置入口。 */
  private async promptWorkbenchSetup(): Promise<void> {
    if (this.workbenchFallbackInFlight) return;
    this.workbenchFallbackInFlight = true;
    try {
      const t = WORKBENCH_SETUP_TEXTS[this.locale()];
      const focused = this.getDialogParent ? this.getDialogParent() : fallbackSafeDialogParent();
      const options = {
        type: 'warning' as const,
        buttons: [t.cancel, t.configure],
        defaultId: 1,
        cancelId: 0,
        noLink: true,
        title: t.title,
        message: t.message,
        detail: t.detail,
      };
      const result = focused
        ? await dialog.showMessageBox(focused, options)
        : await dialog.showMessageBox(options);
      if (result.response === 1) this.onOpenConfig?.();
    } catch (err) {
      log.warn(`tray workbench setup prompt failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.workbenchFallbackInFlight = false;
    }
  }

  init(): void {
    if (this.queryAutoLaunch) {
      this.autoLaunchState = new TrayAutoLaunchState(
        () => this.queryAutoLaunch?.() ?? Promise.resolve(false),
        () => this.rebuildMenu(),
        log,
      );
    }
    const icon = this.getIcon('stopped');
    this.tray = new Tray(icon);
    this.updateTooltip();
    this.rebuildMenu();

    // B-7②：Linux 的 AppIndicator 不派发托盘 click 事件——「左键打开状态
    // 窗口」只在支持 click 的平台接线；Linux 依赖菜单（rebuildMenu 把
    // 「查看状态」固定在菜单顶部承接该职责）。
    if (traySupportsClick(process.platform)) {
      this.tray.on('click', () => this.onOpenStatus?.());
    }
    log.info('Tray initialized');
  }

  /**
   * TR-03：立即回读 OS 真值刷新勾选态（启动 / 设置页写入 / 托盘切换后调用）。
   * 未注入查询通道时保持当前值（false），不抛错。
   */
  refreshAutoLaunch(): Promise<boolean> {
    return this.autoLaunchState?.refresh() ?? Promise.resolve(this.autoLaunchState?.checked ?? false);
  }

  setStatus(status: ExecutorStatus): void {
    if (this.currentStatus === status) return;
    this.currentStatus = status;
    this.tray?.setImage(this.getIcon(status));

    this.updateTooltip();
    this.rebuildMenu();
  }

  /**
   * 注入当前运行中任务数（① 托盘实时活动）。同源 meta 扫描驱动；
   * 计数未变化时不重建菜单 / 提示，避免 fs.watch 突发事件刷爆原生菜单。
   */
  setRunningCount(count: number): void {
    const next = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
    if (this.runningCount === next) return;
    this.runningCount = next;
    this.updateTooltip();
    this.rebuildMenu();
  }

  /**
   * W31-C1：注入冲突三态（由 executorProcess 的冲突回调驱动）。
   *
   * 值与已知不同才碰原生 tooltip —— setToolTip 是原生调用，重复调用会闪。
   * 传 null（未上报/端点不可用）按「无冲突」渲染：旧 bundle 恒缺席该键，
   * 不能因此给所有用户加一句假的冲突提示。
   */
  setRegistrationConflict(conflict: boolean | null): void {
    if (this.registrationConflict === conflict) return;
    this.registrationConflict = conflict;
    this.updateTooltip();
  }

  /** Agent 只改菜单和提示；托盘图标仍专指执行器连接状态。 */
  setAgentStatus(status: AgentStatusSnapshot): void {
    // R5-T2：早退比较改成全字段签名——lastAssignmentId / lastEffectiveProfile
    // 变化也必须重绘，否则新指派/换档位后菜单一直停在上一单的展示。
    if (agentStatusSignature(this.agentStatus) === agentStatusSignature(status)) return;
    this.agentStatus = status;
    this.updateTooltip();
    this.rebuildMenu();
  }

  /**
   * T3：注入按需下载的运行时状态（由 index.ts 挂到 RuntimeProvisioner.onSnapshot）。
   *
   * 节流在这里做（整百分点 / 状态变化），**不是**在 provisioner 里——provisioner
   * 的节流管的是跨回调频率，托盘这一层管的是「原生菜单重建频率」，两者混在
   * 一起会互相抵消。
   */
  setRuntimeStatus(snapshot: RuntimeProvisionSnapshot | null): void {
    const previous = this.runtimeStatus;
    this.runtimeStatus = snapshot;
    if (snapshot === null) {
      if (previous !== null) this.rebuildMenu();
      return;
    }
    if (previous !== null && previous.status === snapshot.status && previous.reason === snapshot.reason) {
      if (snapshot.status !== 'downloading') return;
      // 同状态同原因的进度更新：整百分点没变就不重建菜单。
      if (runtimePercent(previous) === runtimePercent(snapshot)) return;
    }
    this.rebuildMenu();
  }

  /**
   * C11（Wave 29）：注入数字员工待办视图（由 index.ts 挂在 attention 的
   * `subscribe` 上）。
   *
   * 重建纪律沿用托盘既有口径：**只有展示内容变化才重建**——attention 每 30s 推
   * 一次，数值不变也 rebuild 会让原生菜单无谓闪烁。托盘未就绪（`init()` 之前）
   * 或已销毁时空转：值照存，`init()` 里的第一次 rebuildMenu 天然带上它。
   */
  setEmployeeAttention(view: EmployeeTrayView | null): void {
    const previous = this.employeeAttention;
    this.employeeAttention = view;
    if (!shouldRebuildEmployeeTray(previous, view)) return;
    if (!this.tray || this.tray.isDestroyed()) return;
    this.rebuildMenu();
  }

  /**
   * R9 #4：同步专注/勿扰模式到托盘。按展示签名（mode 三态）做差分，
   * 展示未变化时不重建原生菜单与 tooltip，保持零闪烁。
   */
  setFocusMode(state: NotifierFocusModeState): void {
    const nextMode: NotifierFocusMode = state.mode;
    const nextUntil = nextMode === 'all' ? null : state.untilMs;
    const prevSignature = this.focusMode;
    this.focusMode = nextMode;
    this.focusUntilMs = nextUntil;
    if (prevSignature === nextMode) return; // constant-time-exempt: 托盘图标签名状态比较，非凭据
    if (!this.tray || this.tray.isDestroyed()) return;
    this.updateTooltip();
    this.rebuildMenu();
  }

  getFocusMode(): NotifierFocusModeState {
    return { mode: this.focusMode, untilMs: this.focusUntilMs };
  }

  /** T3：运行时状态的菜单段（未触发过下载时为空，不占菜单位置）。 */
  private runtimeMenuItems(t: TrayTexts): Electron.MenuItemConstructorOptions[] {
    const snapshot = this.runtimeStatus;
    if (!snapshot) return [];
    const statusText = t.runtimeStatus[snapshot.status] ?? snapshot.status;
    const percent = runtimePercent(snapshot);
    const detail =
      snapshot.status === 'failed' || snapshot.status === 'cancelled'
        ? truncateRuntimeMessage(snapshot.message ?? '')
        : percent === null ? '' : String(percent) + '%';
    const items: Electron.MenuItemConstructorOptions[] = [
      { label: t.runtimeStatusLine(statusText, detail), enabled: false },
    ];
    if (snapshot.status === 'downloading') {
      items.push({ label: t.runtimeCancel, click: () => this.onCancelRuntimeDownload?.() });
    } else if (snapshot.retryable && (snapshot.status === 'failed' || snapshot.status === 'cancelled')) {
      // 不可重试（config / integrity）时**不给**重试按钮：同一份清单再下一次
      // 只会再失败一次，给出按钮等于承诺一件做不到的事。
      items.push({ label: t.runtimeRetry, click: () => this.onRetryRuntimeDownload?.() });
    }
    return items;
  }

  private updateTooltip(): void {
    // NETOPT-DEBT：locale 一次判定全行共用——Agent 活动标签与 tooltip 其余段
    // 必须同语言（双语收尾：agent-status-view 标签已入 tray-texts 双语表）。
    const locale = this.locale();
    const t = this.texts(locale);
    const activity = this.runningCount > 0 ? t.activitySuffix(this.runningCount) : '';
    // W31-C1：冲突态只在 tooltip 里追加一句（状态段照旧——冲突期间心跳是成功的）。
    const conflict = this.registrationConflict === true ? t.conflictSuffix : '';
    const focus = this.focusMode !== 'all' ? t.focusModeSuffix : '';
    this.tray?.setToolTip(
      `${t.tooltip[this.currentStatus]}${activity}${conflict}${focus}${t.agentSuffix(agentActivityLabel(this.agentStatus, locale))}`,
    );
  }

  rebuildMenu(): void {
    const locale = this.locale();
    const t = this.texts(locale);
    const status = this.currentStatus;
    const isActive = isTrayStopActive(status);
    // TR-03：只认 OS 真值缓存；config.autoStart（期望值）不参与勾选渲染。
    const autoLaunchEnabled = this.autoLaunchState?.checked ?? false;
    const separator: Electron.MenuItemConstructorOptions = { type: 'separator' };

    const template: Electron.MenuItemConstructorOptions[] = [
      // B-7②：Linux AppIndicator 无 click 事件——菜单顶部固定「查看状态」，
      // 承接其他平台左键单击打开状态窗口的职责。
      ...(traySupportsClick(process.platform)
        ? []
        : [
            { label: t.viewStatus, click: () => this.onOpenStatus?.() },
            separator,
          ]),
      { label: `${t.statusPrefix}: ${t.statusLabel[status]}`, enabled: false },
      ...(this.runningCount > 0
        ? [{ label: t.activityLine(this.runningCount), enabled: false } as Electron.MenuItemConstructorOptions]
        : []),
      { label: t.agentLine(agentActivityLabel(this.agentStatus, locale)), enabled: false },
      {
        label: t.agentProcessedLine(
          this.agentStatus.processed,
          agentOutcomeLabel(this.agentStatus.lastOutcome, locale),
        ),
        enabled: false,
      },
      // C11（Wave 29）：数字员工常驻入口 + 待办计数（未知段显示「—」）。
      // 段内两项（信息行 + 打开）成对出现，因此整段自带前置分隔线；后面既有的
      // `{ type: 'separator' }` 继续承接启停段，不出现连续分隔线。
      { type: 'separator' },
      ...employeeTrayMenuItems({
        view: this.employeeAttention,
        locale,
        openEnabled: this.onOpenEmployeeTab !== null,
        onOpen: () => this.onOpenEmployeeTab?.(),
      }),
      // T3：按需下载的运行时状态（未触发过下载时整段不出现）。
      ...(this.runtimeStatus ? [separator, ...this.runtimeMenuItems(t)] : []),
      { type: 'separator' },
      {
        label: t.startExecutor,
        enabled: !isActive,
        click: () => this.runStartStop('start'),
      },
      {
        label: t.stopExecutor,
        enabled: isActive,
        click: () => this.runStartStop('stop'),
      },
      { type: 'separator' },
      ...(this.onOpenQuickAsk
        ? [{ label: t.quickAsk, click: () => this.onOpenQuickAsk?.() }]
        : []),
      {
        label: t.viewStatus,
        click: () => this.onOpenStatus?.(),
      },
      {
        label: t.openWorkbench,
        click: () => { void this.openWorkbench(); },
      },
      {
        label: t.openConfig,
        click: () => this.onOpenConfig?.(),
      },
      {
        label: t.openHistory,
        click: () => this.onOpenHistory?.(),
      },
      {
        label: t.openApps,
        click: () => this.onOpenApps?.(),
      },
      { type: 'separator' },
      {
        // V4 审计 P2：与设置页「检查更新」同一条用户主动检查链路（错误经
        // updater:error 广播显性化；dev 未打包时静默 no-op）。
        label: t.checkUpdate,
        click: () => this.onCheckForUpdate?.(),
      },
      {
        // V4 审计 P2：任务日志目录直达入口（托盘态不必先开窗再进历史页）。
        label: t.openLogFolder,
        click: () => this.onOpenLogFolder?.(),
      },
      { type: 'separator' },
      {
        label:
          this.focusMode === 'all'
            ? t.focusModeDnd30m
            : this.focusMode === 'critical_only'
              ? t.focusModeCriticalActive
              : t.focusModeActive,
        type: 'checkbox',
        checked: this.focusMode !== 'all',
        click: () => {
          const enableDnd30m = this.focusMode === 'all';
          void Promise.resolve(this.onToggleFocusMode?.(enableDnd30m)).catch((err: unknown) => {
            log.warn(`tray toggle focus mode failed: ${err instanceof Error ? err.message : String(err)}`);
          });
        },
      },
      {
        label: t.autoLaunch,
        type: 'checkbox',
        checked: autoLaunchEnabled,
        click: (item) => this.onToggleAutoLaunch?.(item.checked),
      },
      { type: 'separator' },
      {
        label: t.quit,
        click: () => app.quit(),
      },
    ];

    this.tray?.setContextMenu(Menu.buildFromTemplate(template));
    // i18n-DESK-01：语言设置变更后 finalizeConfigSave 只调 rebuildMenu——tooltip
    // 必须跟着一起换语言，否则会出现「菜单已是英文、悬停提示仍是中文」的混语
    // 界面（locale 是按当前设置实时判定的，两者必须同进同出）。
    this.updateTooltip();
    // TR-03：任何一次菜单重建都顺手回读 OS 真值——设置页 autolaunch:set 后
    // 主进程只调 rebuildMenu，这里必须把勾选态同步到系统真实状态。
    if (this.autoLaunchState) void this.autoLaunchState.refresh();
  }

  private getIcon(status: ExecutorStatus): Electron.NativeImage {
    const iconMap: Record<ExecutorStatus, string> = {
      online:  'tray-online@2x.png',
      offline: 'tray-offline@2x.png',
      pending: 'tray-pending@2x.png',
      stopped: 'tray-offline@2x.png',
    };
    // 托盘图标目录双路径探测（对齐 window-manager QA-12 先例），三种形态：
    //   1) 打包：tray-*.png 经 electron-builder extraResources 落在
    //      <install>/resources/assets，用 process.resourcesPath 拼；
    //   2) 正常 dev（npm run dev / electron .）：getAppPath()=应用根，
    //      取 <appRoot>/assets；
    //   3) 裸 electron 直跑 dist/main/index.js（playwright _electron.launch /
    //      e2e）：getAppPath()===__dirname（dist/main），候选 1 会解析成
    //      dist/main/assets（不存在，QA-12 同源问题）——候选 2 用 __dirname
    //      上两级（=应用根；打包态则落在 resources/，同样正确）补位。
    // 按顺序取第一个「图标文件确实存在」的目录；都找不到时落回首选候选，
    // 交给下方 isEmpty 兜底（createEmpty + log.warn）。
    const iconFile = iconMap[status];
    const candidateDirs = [
      app.isPackaged
        ? path.join(process.resourcesPath, 'assets')
        : path.join(app.getAppPath(), 'assets'),
      path.join(__dirname, '../../assets'),
    ];
    const iconDir = candidateDirs.find((dir) => existsSync(path.join(dir, iconFile)))
      ?? candidateDirs[0];
    const iconPath = path.join(iconDir, iconFile);
    const img = nativeImage.createFromPath(iconPath);
    // 回退：所有候选目录都没有该图标文件时用空图标避免崩溃
    if (img.isEmpty()) {
      log.warn(`Tray icon not found: ${iconPath}`);
      return nativeImage.createEmpty();
    }
    return img;
  }
}
