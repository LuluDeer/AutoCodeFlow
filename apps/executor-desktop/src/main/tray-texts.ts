/**
 * 审计二轮 B-7②：托盘文案双语常量表。
 *
 * tray.ts 顶层 import electron——selftest 环境（纯 node）加载不了它，因此
 * 文案表与语言判定抽成无 electron 依赖的纯模块（同 updater-runcheck 的可测
 * 性理由），行为由 tray-texts.selftest.ts 直接驱动。
 *
 * 语言判定：**先看用户设置，再看系统语言**（i18n-DESK-01）。判定本体在
 * ui-language.ts（可切换设置 zh/en/auto 的唯一事实源，渲染层共用同一份）：
 *   · uiLanguage = 'zh' / 'en' → 直接用（显式设置**优先于** app.getLocale()）；
 *   · 'auto' 或未提供        → app.getLocale() 前缀 `en*` → 英文，其余回落中文；
 *   · 非法值（手改 config.json）→ 默认中文。
 * 托盘菜单每次 rebuildMenu 都重新判定并重建菜单——保存语言设置后
 * （ipc-handlers 的 finalizeConfigSave 会 rebuildMenu）**无需重启应用**即切换。
 *
 * 覆盖口径：tray.ts 原第 63-124 行的硬编码中文（tooltip + 菜单全部标签），
 * 以及 agent-status-view.ts 的 Agent 活动/结果标签（NETOPT-DEBT 双语收尾：
 * 原为遗留项，现已迁入本表——agent-status-view.ts 只保留「状态 → 键」映射，
 * 文案本体全部在本表，杜绝第三处硬编码文案）。
 */
// i18n-DESK-01：语言判定收口到 ui-language.ts——渲染层 i18n.ts 与本模块共用
// 同一份规则（本模块只把它的结果收窄成 TrayLocale 这个名字）。
import { resolveUiLanguage } from './ui-language';

export type TrayLocale = 'en' | 'zh';

/** 托盘状态的四个取值（与 ExecutorStatus 对齐；独立声明避免拉入 electron 侧模块）。 */
export type TrayExecutorStatus = 'online' | 'offline' | 'pending' | 'stopped';

/** Agent 活动状态分支键（agent-status-view.ts 的状态机出口；文案查本表）。 */
export type AgentActivityState =
  | 'working'
  | 'workingAfterStop'
  | 'disabled'
  | 'awaitingConfig'
  | 'polling';

/** Agent 处理结果键（与 agent/loop 的 outcome 枚举对齐；none = 无记录）。 */
export type AgentOutcomeKey =
  | 'delivered'
  | 'deliver_failed'
  | 'clarification_requested'
  | 'escalated'
  | 'gate_stopped'
  | 'permission_denied'
  | 'error'
  | 'host_error'
  | 'none';

export interface TrayTexts {
  /** 托盘 tooltip 的执行器状态段。 */
  tooltip: Record<TrayExecutorStatus, string>;
  /** 菜单首行状态段。 */
  statusLabel: Record<TrayExecutorStatus, string>;
  /** 菜单状态行前缀（`状态: ● 在线` / `Status: ● Online`）。 */
  statusPrefix: string;
  /** Agent 活动标签（键 = AgentActivityState，消费方 agent-status-view.ts）。 */
  agentActivity: Record<AgentActivityState, string>;
  /** Agent 最近结果标签（键 = AgentOutcomeKey；未知 outcome 由消费方回退原文）。 */
  agentOutcomes: Record<AgentOutcomeKey, string>;
  /** Agent 活动行。 */
  agentLine: (activity: string) => string;
  /** tooltip 的 Agent 尾段（zh：`；Agent：…`，en：`; Agent: …`）。 */
  agentSuffix: (activity: string) => string;
  /** 托盘菜单「运行中任务数」行（n > 0 时才出现）。 */
  activityLine: (running: number) => string;
  /** tooltip 的运行中任务尾段（接在执行器状态之后、Agent 段之前）。 */
  activitySuffix: (running: number) => string;
  /**
   * W31-C1：执行器 `/token` 409 慢性冲突态在 tooltip 里的**追加句**。
   *
   * 只在冲突态出现（调用方传 `''` 表示无冲突/未上报 ⇒ 什么都不加）。它**不改**状态段：
   * 冲突期间心跳是成功的、托盘照旧显示「在线」——但用户必须能看到「在线但任务派不进来」
   * 的原因，否则只能翻执行器日志。
   */
  conflictSuffix: string;
  /** Agent 处理统计行。 */
  agentProcessedLine: (processed: number, lastOutcome: string) => string;
  /**
   * T3：按需下载的运行时的菜单行（标签 + 进度/原因）。
   *
   * 为什么进托盘而不是只写日志：运行时的下载/失败是**用户可感知的用户动作**
   * （没有浏览器能力就无法执行声明 browser 的 SOP），托盘是常驻进程里唯一
   * 总能看到的界面；只写日志等于「静默降级」。
   */
  runtimeStatusLine: (label: string, detail: string) => string;
  /** 运行时状态词（键与 ProvisionStatus 对齐）。 */
  runtimeStatus: Record<'idle' | 'downloading' | 'ready' | 'failed' | 'cancelled', string>;
  /** 下载中：取消。 */
  runtimeCancel: string;
  /** 失败/已取消：重试。 */
  runtimeRetry: string;
  startExecutor: string;
  stopExecutor: string;
  viewStatus: string;
  /** 阶段 A（ADR-044）：打开业务工作台窗口。 */
  openWorkbench: string;
  openConfig: string;
  openHistory: string;
  /** V4-4：托盘菜单补齐第四 Tab（X-04 顺带项：菜单原只覆盖 3/4） */
  openApps: string;
  /** V4 审计 P2：托盘「检查更新」（用户主动检查，与设置页同链路）。 */
  checkUpdate: string;
  /** V4 审计 P2：托盘「打开日志文件夹」（任务日志目录直达入口）。 */
  openLogFolder: string;
  /**
   * C11（Wave 29）：托盘「数字员工」信息行。
   *
   * 两个计数由调用方（tray-employee.ts）先归一成文本：未知/降级时传占位符
   * `—`，**绝不传 0**——0 是「确实是零」，两者在托盘上必须看得出区别。
   */
  employeeLine: (pendingApproval: string, pendingEffect: string) => string;
  /** C11：托盘「打开数字员工」（聚焦主窗的数字员工页签）。 */
  employeeOpen: string;
  /** R9 #4：托盘快捷动作——打开 Quick-Ask 浮窗。 */
  quickAsk: string;
  /** R9 #4：托盘快捷动作——勿扰模式（30 分钟）/ 关闭。 */
  focusModeDnd30m: string;
  focusModeActive: string;
  focusModeCriticalActive: string;
  focusModeSuffix: string;
  autoLaunch: string;
  quit: string;
}

export const TRAY_TEXTS: Record<TrayLocale, TrayTexts> = {
  zh: {
    tooltip: {
      online: 'AutoCodeFlow Executor — 在线 ●',
      offline: 'AutoCodeFlow Executor — 离线 ○',
      pending: 'AutoCodeFlow Executor — 启动中 ◐',
      stopped: 'AutoCodeFlow Executor — 已停止',
    },
    statusLabel: {
      online: '● 在线',
      offline: '○ 离线',
      pending: '◐ 启动中...',
      stopped: '— 已停止',
    },
    statusPrefix: '状态',
    agentActivity: {
      working: '正在处理指派',
      workingAfterStop: '正在处理当前指派（已停止接新单）',
      disabled: '未启用',
      awaitingConfig: '已启用，等待完成连接配置',
      polling: '已启用，正在轮询指派',
    },
    agentOutcomes: {
      delivered: '候选应用已交付',
      deliver_failed: '候选应用交付失败',
      clarification_requested: '已发起澄清',
      escalated: '已转人工',
      gate_stopped: '达到执行上限',
      permission_denied: '权限不足',
      error: '执行失败',
      host_error: '托管异常',
      none: '暂无',
    },
    agentLine: (activity) => `Agent：${activity}`,
    agentSuffix: (activity) => `；Agent：${activity}`,
    activityLine: (running) => `运行中 ${running} 个任务`,
    activitySuffix: (running) => `；运行中 ${running} 个任务`,
    conflictSuffix: '；注册冲突：令牌与中台不一致（409），任务不会被派发',
    agentProcessedLine: (processed, lastOutcome) =>
      `Agent 已处理 ${processed} 个指派；最近结果：${lastOutcome}`,
    runtimeStatusLine: (label, detail) => `浏览器运行时：${label}${detail ? ' ' + detail : ''}`,
    runtimeStatus: {
      idle: '未下载',
      downloading: '下载中',
      ready: '已就绪',
      failed: '下载失败',
      cancelled: '已取消',
    },
    runtimeCancel: '取消运行时下载',
    runtimeRetry: '重试运行时下载',
    startExecutor: '启动执行器',
    stopExecutor: '停止执行器',
    viewStatus: '查看状态...',
    openWorkbench: '打开工作台...',
    openConfig: '打开配置...',
    openHistory: '历史日志...',
    openApps: '打开应用...',
    checkUpdate: '检查更新...',
    openLogFolder: '打开日志文件夹',
    employeeLine: (pendingApproval, pendingEffect) =>
      `数字员工：待审批 ${pendingApproval} · 待生效 ${pendingEffect}`,
    employeeOpen: '打开数字员工',
    quickAsk: '快捷提问...',
    focusModeDnd30m: '勿扰模式（30 分钟）',
    focusModeActive: '勿扰模式：已开启（点击关闭）',
    focusModeCriticalActive: '专注模式：仅关键通知（点击关闭）',
    focusModeSuffix: '；勿扰中',
    autoLaunch: '开机自启',
    quit: '退出',
  },
  en: {
    tooltip: {
      online: 'AutoCodeFlow Executor — Online ●',
      offline: 'AutoCodeFlow Executor — Offline ○',
      pending: 'AutoCodeFlow Executor — Starting ◐',
      stopped: 'AutoCodeFlow Executor — Stopped',
    },
    statusLabel: {
      online: '● Online',
      offline: '○ Offline',
      pending: '◐ Starting...',
      stopped: '— Stopped',
    },
    statusPrefix: 'Status',
    agentActivity: {
      working: 'Working on an assignment',
      workingAfterStop: 'Finishing current assignment (not accepting new ones)',
      disabled: 'Not enabled',
      awaitingConfig: 'Enabled, waiting for connection setup',
      polling: 'Enabled, polling for assignments',
    },
    agentOutcomes: {
      delivered: 'Candidate app delivered',
      deliver_failed: 'Candidate app delivery failed',
      clarification_requested: 'Clarification requested',
      escalated: 'Escalated to human',
      gate_stopped: 'Execution limit reached',
      permission_denied: 'Permission denied',
      error: 'Execution failed',
      host_error: 'Agent host error',
      none: 'None yet',
    },
    agentLine: (activity) => `Agent: ${activity}`,
    agentSuffix: (activity) => `; Agent: ${activity}`,
    activityLine: (running) => `Running: ${running} task(s)`,
    activitySuffix: (running) => `; Running: ${running} task(s)`,
    conflictSuffix: '; Registration conflict: token mismatched with the platform (409), tasks are not dispatched',
    agentProcessedLine: (processed, lastOutcome) =>
      `Agent processed ${processed} assignments; last outcome: ${lastOutcome}`,
    runtimeStatusLine: (label, detail) => `Browser runtime: ${label}${detail ? ' ' + detail : ''}`,
    runtimeStatus: {
      idle: 'not downloaded',
      downloading: 'downloading',
      ready: 'ready',
      failed: 'download failed',
      cancelled: 'cancelled',
    },
    runtimeCancel: 'Cancel runtime download',
    runtimeRetry: 'Retry runtime download',
    startExecutor: 'Start Executor',
    stopExecutor: 'Stop Executor',
    viewStatus: 'View Status...',
    openWorkbench: 'Open Workbench...',
    openConfig: 'Open Settings...',
    openHistory: 'History Logs...',
    openApps: 'Open Apps...',
    checkUpdate: 'Check for Updates...',
    openLogFolder: 'Open Log Folder',
    employeeLine: (pendingApproval, pendingEffect) =>
      `Employees: ${pendingApproval} awaiting approval · ${pendingEffect} awaiting effect`,
    employeeOpen: 'Open Employees',
    quickAsk: 'Quick-Ask...',
    focusModeDnd30m: 'Focus Mode (DND 30m)',
    focusModeActive: 'Focus Mode: On (Click to Disable)',
    focusModeCriticalActive: 'Focus Mode: Critical Only (Click to Disable)',
    focusModeSuffix: '; DND',
    autoLaunch: 'Launch at Login',
    quit: 'Quit',
  },
};

/**
 * 托盘 locale 判定。
 *
 * i18n-DESK-01：新增可选第二参数 `setting`（已落盘的 uiLanguage）。不传时
 * 行为与改动前**逐字一致**（`en*` → 英文，其余 → 中文）——既有调用点与既有
 * 断言不受影响；传了 'zh' / 'en' 则显式设置**优先于** app.getLocale()。
 */
export function resolveTrayLocale(getLocale: () => string, setting?: unknown): TrayLocale {
  return resolveUiLanguage(getLocale, setting);
}

/**
 * Linux 的 AppIndicator 协议不派发托盘 click 事件（Electron 已知限制）——
 * 「左键单击打开状态窗口」只在支持 click 的平台接线；Linux 一律依赖菜单
 * （rebuildMenu 在 linux 下把「查看状态」固定在菜单顶部承接该职责）。
 */
export function traySupportsClick(platform: string): boolean {
  return platform !== 'linux';
}
