/**
 * DSK-04：系统通知 Electron 面。规则判断全部在 notifier-rules.ts（纯函数、
 * selftest 覆盖）；本模块只做三件事：
 *  1) 持有 Notification 开关（notifyEnabled，config-store 持久化）；
 *  2) 调用规则层决定是否通知，构造通知内容（不含 token / errorMessage /
 *     绝对路径——见 notifier-rules.ts 头注的安全约束；任务通知附「耗时」，
 *     来自 meta 的纯数字 startTime/endTime，同属安全白名单内的元数据）；
 *  3) 点击通知按类型路由（C-03）：任务终态通知 → 打开历史窗口；执行器
 *     离线等状态通知 → 聚焦状态窗口（windowManager 回调注入，避免循环
 *     引用，对齐 tray.ts 的回调注入形态；history 回调缺省回落状态窗口）。
 *
 * Electron Notification 在裸 Node selftest 下不可用，因此本文件不进
 * selftest 编译面；可测逻辑全部下沉到 notifier-rules.ts。
 */
import { Notification, app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import log from './logger';
import {
  ExecutorStatusLike,
  NOTIFY_COALESCE_WINDOW_MS,
  decideScan,
  hasSensitiveTitleContent,
  inQuietHours,
  notifyCoalesceKey,
  normalizeHistoryNotificationLink,
  pruneSeenByLiveFiles,
  sanitizeNotifyText,
  shouldNotifyExecutorStatus,
  shouldReuseCoalesce,
} from './notifier-rules';
// F-27（UIUX 审计 2026-10-25）：通知文案双语——语言判定与托盘/渲染层同一来源
// （ui-language.ts），文案表在 ui-texts.ts（扁平点号键，zh/en 对齐有 selftest）。
// 本文件顶层 import electron（Notification），文案表抽在无依赖纯模块里，
// 判定/插值行为可由 ui-texts.selftest 直接驱动。
import { resolveUiLanguage } from './ui-language';
import { uiText } from './ui-texts';
import {
  employeeAttentionCoalesceKey,
  employeeAttentionCopy,
  employeeAttentionNotificationsAllowed,
  type EmployeeAttentionNotice,
} from './acf-console/employee-attention';

/** 轮询 workDir/meta 的间隔（ms）。终态由 executor-node 落盘，轮询即可，
 *  无需新增 IPC 通道。 */
export const META_POLL_INTERVAL_MS = 4_000;

/** 通知点击路由目标（C-03）：'history' = 任务终态通知开历史窗口；
 *  'status' = 状态类通知（离线等）聚焦状态窗口；
 *  'workbench' = 本地会话待审批通知回到主窗工作台 Tab；
 *  'employee' = 数字员工待审批通知回到主窗数字员工 Tab（C1）。 */
type NotifyTarget = 'status' | 'history' | 'workbench' | 'employee';

/** P1 #8：主进程专注/勿扰模式（与渲染层 FocusFilterMode 同值域）。 */
export type NotifierFocusMode = 'all' | 'critical_only' | 'silent_digest';

export interface NotifierFocusModeState {
  mode: NotifierFocusMode;
  untilMs: number | null;
}

/** 通知紧急度分级：normal 在 critical_only/silent_digest 抑制；critical 在 silent_digest 抑制；emergency 始终穿透。 */
export type NotifyUrgency = 'normal' | 'critical' | 'emergency';

/** P1 #8：专注/勿扰模式入参白名单归一（非法输入 fail-closed 为 null；已过期自动回落 all）。 */
export function normalizeNotifierFocusMode(
  raw: unknown,
  nowMs: number = Date.now(),
): NotifierFocusModeState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const mode = record.mode;
  if (mode !== 'all' && mode !== 'critical_only' && mode !== 'silent_digest') return null;
  if (mode === 'all') return { mode: 'all', untilMs: null };
  const rawUntil = record.untilMs;
  if (rawUntil === null || rawUntil === undefined) {
    return { mode, untilMs: null };
  }
  if (typeof rawUntil !== 'number' || !Number.isFinite(rawUntil)) return null;
  const untilMs = Math.trunc(rawUntil);
  if (untilMs <= nowMs) return { mode: 'all', untilMs: null };
  return { mode, untilMs };
}

/** P1 #8：专注/勿扰模式抑制判定（纯函数，含到点自动过期）。 */
export function shouldSuppressForFocusMode(
  mode: NotifierFocusMode,
  untilMs: number | null,
  urgency: NotifyUrgency,
  nowMs: number = Date.now(),
): { suppressed: boolean; expired: boolean } {
  if (mode === 'all') return { suppressed: false, expired: false };
  if (untilMs !== null && nowMs >= untilMs) {
    return { suppressed: false, expired: true };
  }
  if (mode === 'critical_only') {
    return { suppressed: urgency === 'normal', expired: false };
  }
  return { suppressed: urgency !== 'emergency', expired: false };
}

/** T1：点击任务通知时带给窗口管理器的深链载荷（已经主进程白名单归一）。 */
type HistoryOpenPayload = ReturnType<typeof normalizeHistoryNotificationLink>;

/** R5/R6：本地会话待审批 / 成功 / 失败事件（local-agent/ipc.ts 的事件桥注入 notifier）。 */
export interface LocalSessionAttentionPayload {
  sessionId: string;
  status: 'waiting_approval' | 'succeeded' | 'failed';
  title: string;
  goal: string;
  /** failed 事件的可选失败原因（原始 error / lastFailure.hint）；通知层清洗截断 ≤80 字。 */
  error?: string;
}

/** 通知正文里的会话标题上限（比 UI 的 80 字更短，避免系统通知被截断后只剩省略号）。 */
export const LOCAL_ATTENTION_TITLE_MAX = 40;

/** 失败通知正文里的失败原因上限。 */
export const LOCAL_ATTENTION_ERROR_MAX = 80;

/**
 * TR-08：系统通知不可用的稳定原因码。UI 侧据此渲染双语原因；绝不把系统
 * 原始错误串（可能含路径/驱动细节）直接带进设置页。
 *  - `not-supported`：`Notification.isSupported()===false`（无通知服务/权限被策略禁用）；
 *  - `show-failed`：构造或 `show()` 抛错（通知服务异常/权限拒绝的等价路径）。
 */
export type NotifyFailureReason = 'not-supported' | 'show-failed';

export interface NotifyFailure {
  reason: NotifyFailureReason;
  /** 失败发生时刻（epoch ms）。 */
  time: number;
}

/**
 * R5/R6 去重判据（纯函数，ipc.ts 事件桥每个事件调用一次并自行保存上一状态）：
 * 只在**进入** waiting_approval / succeeded / failed 的那次事件提醒；同状态重复
 * 事件不重复提醒；离开后再次进入（同一会话的下一轮审批 / 重试后再终态）重新
 * 提醒。waiting_approval → failed、failed → succeeded、succeeded → failed 都是
 * 状态变化，按新终态通知提醒；queued/running/idle/cancelled 永不提醒。
 */
export function shouldEmitLocalSessionAttention(
  previousStatus: string | undefined,
  nextStatus: string,
): boolean {
  return (
    (nextStatus === 'waiting_approval' || nextStatus === 'succeeded' || nextStatus === 'failed') &&
    previousStatus !== nextStatus
  );
}

/**
 * R30/R31：敏感特征闸已下沉到 notifier-rules.ts（纯函数、可被 selftest 直接
 * 断言）。本地会话标题 / 失败原因与任务终态 taskName 共用同一份
 * hasSensitiveTitleContent（NFKC、完整原文、截断前）。
 */

/**
 * R5/R30：通知正文只允许出现清洗后的会话标题。命中凭据 / 任意位置绝对路径 /
 * URL / 控制字符 / 长随机串时整段丢弃（返回 null），调用方回退通用文案。
 * 通知是锁屏可见面，绝不能把 workspaceRoot 或用户 prompt 里的敏感内容带出去。
 */
export function localSessionAttentionTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (hasSensitiveTitleContent(raw)) return null;
  return sanitizeNotifyText(raw, LOCAL_ATTENTION_TITLE_MAX);
}

/**
 * R6/R31：失败通知的失败原因清洗。通知是锁屏可见面：复用 R30 标题同一
 * 敏感闸 hasSensitiveTitleContent（NFKC、完整原文、截断前）——命中路径 /
 * URL / Bearer / Basic / AKIA / AIza / 私钥 / 长随机 / 控制字符时整段丢弃，
 * 由调用方回落 title-only / 通用文案；未命中才 sanitizeNotifyText 截断 ≤80 字。
 */
export function localSessionFailureReason(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (hasSensitiveTitleContent(raw)) return null;
  return sanitizeNotifyText(raw, LOCAL_ATTENTION_ERROR_MAX);
}

/**
 * R24：本地会话通知深链里的 sessionId 清洗（只取 payload.sessionId，绝不拼
 * workspaceRoot / prompt / 错误信息）。锁屏可见的深链对象同样按安全载荷口径：
 * 非空、≤128、无路径/凭据特征；任一项命中即整段丢弃（只切 Tab，不定位会话）。
 */
export function localSessionDeepLinkId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim();
  if (!cleaned || cleaned.length > 128) return null;
  if (/[\\/]/.test(cleaned)) return null;
  if (/(sk-|ghp_|github_pat_|eyJ)[A-Za-z0-9._~+/=-]{8,}/i.test(cleaned)) return null;
  if (/(api[_-]?key|token|secret|password|authorization|credential)\s*[:=]/i.test(cleaned)) return null;
  return cleaned;
}

/**
 * C-03：从定稿 meta（executor-node writeExecMeta 的 merge 产物）提取任务
 * 耗时（ms）。只读 startTime/endTime 两个数字字段——errorMessage / token /
 * 绝对路径等敏感数据一律不读不进通知（notifier-rules.ts 头注的安全约束是
 * 红线）。endTime 缺失（异常中断 / running 期被扫到）或区间非法返回 null，
 * 正文不附耗时。
 */
function extractDurationMs(raw: unknown): number | null {
  if (raw === null || typeof raw !== 'object') return null;
  const meta = raw as Record<string, unknown>;
  const startTime = meta.startTime;
  const endTime = meta.endTime;
  if (typeof startTime !== 'number' || !Number.isFinite(startTime)) return null;
  if (typeof endTime !== 'number' || !Number.isFinite(endTime)) return null;
  const ms = endTime - startTime;
  return ms >= 0 ? ms : null;
}

/**
 * V4-4（X-04）：失败通知补退出码。只读 meta.exitCode 一个数字字段（与
 * startTime/endTime 同属安全白名单口径的元数据）；缺失/非数值返回 null，
 * 正文不附。让用户从通知就能区分「业务失败」与「进程崩溃」。
 */
function extractExitCode(raw: unknown): number | null {
  if (raw === null || typeof raw !== 'object') return null;
  const code = (raw as Record<string, unknown>).exitCode;
  return typeof code === 'number' && Number.isFinite(code) ? code : null;
}

/**
 * 耗时格式化（通知正文用，纯展示）：<60s 只显示秒；跨分显示 m s；跨小时
 * 显示 h m（小时以下秒位对通知场景无意义，直接截断）。
 */
function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/**
 * NETOPT-E P2-5: 增量水位线——已见过的定稿 meta 文件名集合（file → seenAt）。
 * 此前每 4s 对 meta 目录全量 readdir + 全量 stat（pickRecentMetaFiles），而
 * meta 文件只在 history:clear 时删除，N 随任务数无界增长；数千文件后每轮
 * 轮询都同步列目录 + 全量 stat 打 libuv 线程池。改为增量：只有不在本集合
 * 内的文件才 stat/parse（running 中或写入中途读坏的不入集合，下轮重看）。
 * readdir 本身仍全量（没有按 mtime 索引的目录 API），但 stat/parse 只对增量。
 */
export class Notifier {
  private enabled = true;
  /** TR-08：最近一次「系统通知不可用」的失败；成功后清除，避免陈旧降级提示。 */
  private lastFailure: NotifyFailure | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private metaDir: string | null = null;
  /** NETOPT-F P3-1: 扫描重入守卫——慢盘时上一轮 Promise.all 未归零、下一轮
   *  轮询又进 scanMetaDir 时直接跳过（seenStatus 去重不丢通知，只是双倍 I/O）。 */
  private scanning = false;
  /** NETOPT-F P2-1: 首扫静默追平——桌面重启/切 workDir 后第一轮只填
   *  seenStatus/knownFiles 水位线、不弹通知：重启前已终态的任务用户已看过
   *  或已过期，重启后新落终态的任务（不在 knownFiles）正常通知。 */
  private firstScanDone = false;
  /** executionId → 上次见到的 status（success/failed/running），用于去重。 */
  private seenStatus: Map<string, string> = new Map();
  /** 已见过的定稿 meta 文件名（增量水位线，NETOPT-E P2-5）——不再重复
   *  stat/parse；running 中或读坏的不入集合。value 记录 seenAt（供未来
   *  mtime 失效比较；当前 executionId 为平台 UUID 唯一、meta 被 TTL 删后
   *  不会重写同名文件，故 mtime 失效是理论缺口，不实现）。 */
  private knownFiles: Map<string, number> = new Map();
  /** 上次见到的执行器状态（离线通知的转移判断输入）。 */
  private lastExecutorStatus: ExecutorStatusLike | undefined;
  /** 静默时段配置（默认关；起止 HH:MM，跨夜语义在 notifier-rules.inQuietHours）。 */
  private quietHoursEnabled = false;
  private quietStart = '22:00';
  private quietEnd = '08:00';
  /** P1 #8：主进程专注/勿扰模式（支持自动过期定时回收，强制拦截非关键通知）。 */
  private focusMode: NotifierFocusMode = 'all';
  private focusUntilMs: number | null = null;
  private focusExpireTimer: ReturnType<typeof setTimeout> | null = null;
  onFocusModeChanged: ((state: NotifierFocusModeState) => void) | null = null;
  /**
   * 同类通知合并桶：coalesceKey → 仍在 5s 窗口内的原生通知。窗口内同类终态
   * 复用同一条通知更新标题/正文，不连弹；超窗条目在下次 notify 时懒清。
   */
  private coalesced: Map<string, {
    notification: Notification;
    lastAt: number;
    deepLink: HistoryOpenPayload;
    workbenchSessionId: string | null;
    /** C2：员工待办通知对应的会话 id（点击定位用，随合并桶保留最新一次）。 */
    employeeSessionId: string | null;
  }> = new Map();
  private onOpenStatus: (() => void) | null = null;
  /** C-03 / T1：任务终态通知的点击路由目标（缺省回落状态窗口）。载荷为
   *  executionId/taskId/taskName/status 归一后的深链对象，null 表示只切 Tab。 */
  private onOpenHistory: ((payload?: HistoryOpenPayload) => void) | null = null;
  /** R5/R24：点击本地会话通知 → 主窗工作台 Tab（index.ts 注入；缺省回落状态窗）。
   *  无参回调（老调用方）仍可赋值；注入方接收 `{ sessionId }` 以定位具体会话。 */
  onOpenWorkbenchCallback: ((payload?: { sessionId: string }) => void) | null = null;
  /** C1：点击数字员工待审批通知 → 主窗数字员工 Tab（index.ts 注入；缺省回落状态窗）。
   *  C2：注入方接收 `{ sessionId }` 以定位到具体会话。**无参老回调仍然兼容** ——
   *  拿不到会话 id 时按零实参调用（老实现照旧只切 Tab）。 */
  onOpenEmployeeCallback: ((payload?: { sessionId: string }) => void) | null = null;
  /**
   * F-27：已落盘的界面语言设置（uiLanguage）读取回调，由 index.ts 注入（同
   * tray.ts getUiLanguage 的注入方式——notifier 不能 import index.ts 的
   * configStore 单例，那是循环引用）。undefined 时回落系统语言自动判定。
   */
  getUiLanguage: (() => string | undefined) | null = null;

  /** 当前 locale（i18n-DESK-01：显式设置优先，'auto'/未设置才看系统语言）。
   *  每次构造通知时重新判定——保存语言设置后无需重启应用即切换。 */
  private locale(): ReturnType<typeof resolveUiLanguage> {
    return resolveUiLanguage(() => app.getLocale(), this.getUiLanguage?.());
  }

  /** 注入「点击通知 → 打开状态窗口」回调（index.ts 里接 windowManager）。 */
  set onOpenStatusCallback(cb: (() => void) | null) {
    this.onOpenStatus = cb;
  }

  /** 注入「点击任务通知 → 打开历史窗口并落到具体执行」回调（index.ts 接 windowManager）。 */
  set onOpenHistoryCallback(cb: ((payload?: HistoryOpenPayload) => void) | null) {
    this.onOpenHistory = cb;
  }

  /** 同步开关（config-store 启动时注入；IPC autolaunch 同款写法）。 */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * TR-08：读取最近一次系统通知失败。设置页打开时即便尚未触发过任何通知，
   * 也主动探测一次 `Notification.isSupported()`——「系统不支持」应在用户打开
   * 设置页时立即可见，而不是等下一次任务失败/离线通知才暴露。
   */
  getLastFailure(): NotifyFailure | null {
    if (this.lastFailure === null) {
      try {
        if (!Notification.isSupported()) this.recordFailure('not-supported');
      } catch {
        this.recordFailure('show-failed');
      }
    }
    return this.lastFailure;
  }

  /** 记录失败（同原因连续失败只落一条 warn，避免日志刷屏；time 始终刷新）。 */
  private recordFailure(reason: NotifyFailureReason): void {
    const previous = this.lastFailure;
    this.lastFailure = { reason, time: Date.now() };
    if (previous === null || previous.reason !== reason) {
      log.warn(`notify unavailable (${reason})`);
    }
  }

  /** 同步静默时段配置（config-store 启动注入 + 保存后刷新；坏时刻由消毒层兜底）。 */
  setQuietHours(cfg: { enabled: boolean; start: string; end: string }): void {
    this.quietHoursEnabled = cfg.enabled === true;
    this.quietStart = cfg.start;
    this.quietEnd = cfg.end;
  }

  private clearFocusExpireTimer(): void {
    if (this.focusExpireTimer !== null) {
      clearTimeout(this.focusExpireTimer);
      this.focusExpireTimer = null;
    }
  }

  private expireFocusModeIfNeeded(nowMs: number = Date.now()): void {
    if (this.focusMode !== 'all' && this.focusUntilMs !== null && nowMs >= this.focusUntilMs) {
      this.clearFocusExpireTimer();
      this.focusMode = 'all';
      this.focusUntilMs = null;
      this.onFocusModeChanged?.({ mode: 'all', untilMs: null });
    }
  }

  /** P1 #8：设置主进程专注/勿扰模式（含到点自动到期重置为 all）。 */
  setFocusMode(
    input: NotifierFocusModeState,
    nowMs: number = Date.now(),
  ): NotifierFocusModeState {
    const normalized = normalizeNotifierFocusMode(input, nowMs) ?? { mode: 'all', untilMs: null };
    const changed =
      this.focusMode !== normalized.mode || this.focusUntilMs !== normalized.untilMs;
    this.clearFocusExpireTimer();
    this.focusMode = normalized.mode;
    this.focusUntilMs = normalized.untilMs;
    if (this.focusMode !== 'all' && this.focusUntilMs !== null) {
      const remaining = Math.max(1, Math.min(this.focusUntilMs - nowMs, 2_147_483_647));
      this.focusExpireTimer = setTimeout(() => {
        this.focusExpireTimer = null;
        this.expireFocusModeIfNeeded(Date.now());
      }, remaining);
      this.focusExpireTimer.unref?.();
    }
    const current: NotifierFocusModeState = {
      mode: this.focusMode,
      untilMs: this.focusUntilMs,
    };
    if (changed) {
      this.onFocusModeChanged?.(current);
    }
    return current;
  }

  /** P1 #8：读取当前生效的专注/勿扰模式（自动清理已过期的窗口）。 */
  getFocusMode(nowMs: number = Date.now()): NotifierFocusModeState {
    this.expireFocusModeIfNeeded(nowMs);
    return { mode: this.focusMode, untilMs: this.focusUntilMs };
  }

  /**
   * C1：通知此刻是否被开关 / 静默时段 / 勿扰模式抑制。员工 attention 轮询据此决定
   * 「要不要消费去重 key」——被抑制时不消费，静默结束后仍会补一条，
   * 而不是静默吞掉待办。纯判定复用 notifier-rules.inQuietHours。
   */
  isSuppressed(now: Date = new Date()): boolean {
    const nowMs = now.getTime();
    this.expireFocusModeIfNeeded(nowMs);
    if (this.focusMode === 'silent_digest') return true;
    return !employeeAttentionNotificationsAllowed({
      enabled: this.enabled,
      quietHoursEnabled: this.quietHoursEnabled,
      quietStart: this.quietStart,
      quietEnd: this.quietEnd,
      now,
    });
  }

  /**
   * 启动 meta 目录轮询。metaDir 为空（未配置 workDir）时不启动——没有
   * 事件源就没有通知。
   */
  startMetaPolling(metaDir: string | null): void {
    this.stopMetaPolling();
    if (!metaDir) return;
    this.metaDir = metaDir;
    this.timer = setInterval(() => {
      void this.scanMetaDir();
    }, META_POLL_INTERVAL_MS);
    // 轮询定时器不阻止退出（对齐 updater.ts checkTimer.unref() 先例）
    this.timer.unref?.();
  }

  stopMetaPolling(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.metaDir = null;
    // NETOPT-F P3: workDir 切换/执行器停止后清空水位线——新 workDir 是全新
    // 事件源，残留的 knownFiles/seenStatus 会让"撞同名"场景静默丢通知
    // （UUID 文件名当前不会真撞，纯防御收口；也避免跨实例残留 seenStatus
    // 误拦新实例的重复通知判断）。
    this.knownFiles = new Map();
    this.seenStatus = new Map();
    this.coalesced = new Map();
    // NETOPT-F P2-1: 停止后首扫标记复位——下次 start 的首轮重新静默追平。
    this.firstScanDone = false;
  }

  /** 执行器状态回调入口（index.ts 里接 executorProcess/heartbeat 回调）。 */
  onExecutorStatus(status: ExecutorStatusLike): void {
    if (shouldNotifyExecutorStatus(this.lastExecutorStatus, status)) {
      // F-27：文案随界面语言走（原硬编码中文，英文界面混排）。
      const locale = this.locale();
      this.notify(
        uiText(locale, 'notify.executorOffline.title'),
        uiText(locale, 'notify.executorOffline.body'),
        'status',
        undefined,
        null,
        null,
        null,
        'emergency',
      );
    }
    this.lastExecutorStatus = status;
  }

  /**
   * V4 审计 P2：更新可用通知。updater 的 update-available 此前只广播给**已
   * 打开**的窗口（updater.ts broadcast）——托盘应用常态是状态窗关着，用户
   * 永远看不到「有新版本」。updater 经 setUpdateAvailableNotifier 注入本方法
   * （回调注入，不引 updater → notifier 的模块依赖，对齐 onOpenStatusCallback
   * 形态；同版本 6h 周期检查的去重在 updater 侧做）。
   * 安全口径（notifier-rules.ts 头注红线不变）：body 只带版本号——updater 在
   * 调用前已用 isNewerVersion 校验（semver 正则字符集），不含路径/报文/token；
   * 文案与 UpdateBanner 的 available 态同口径。点击路由 status → 聚焦状态窗。
   */
  notifyUpdate(version: string, previouslyDownloaded: boolean): void {
    // F-27：文案随界面语言走（原硬编码中文）。
    const locale = this.locale();
    const body = previouslyDownloaded
      ? uiText(locale, 'notify.updateAvailable.bodyCached', { version })
      : uiText(locale, 'notify.updateAvailable.body', { version });
    this.notify(
      uiText(locale, 'notify.updateAvailable.title'),
      body,
      'status',
      undefined,
      null,
      null,
      null,
      'normal',
    );
  }

  /**
   * R5/R6：本地会话进入等待审批 / 成功终态 / 失败终态 → 系统通知。复用 notify()
   * 的开关/静默/合并语义，不再自建 Notification 或第二套配置。去重由事件桥
   * （ipc.ts 的纯函数 shouldEmitLocalSessionAttention + Map 上一状态）负责，
   * 本方法只做文案与路由。
   * 成功正文只带清洗后的会话标题（≤40 字；命中凭据/绝对路径/URL/控制字符
   * 时回退通用文案）；失败正文另带可选原因摘要（≤80 字；命中路径/凭据时
   * 整段丢弃），不带 goal 原文 / workspaceRoot / 工具参数等敏感内容。
   */
  notifyLocalSessionAttention(payload: LocalSessionAttentionPayload): void {
    const locale = this.locale();
    const sessionTitle = localSessionAttentionTitle(payload.title);
    const sessionId = localSessionDeepLinkId(payload.sessionId);
    if (payload.status === 'waiting_approval') {
      const body = sessionTitle
        ? uiText(locale, 'notify.localApproval.body', { title: sessionTitle })
        : uiText(locale, 'notify.localApproval.bodyGeneric');
      this.notify(
        uiText(locale, 'notify.localApproval.title'),
        body,
        'workbench',
        `local-approval:${payload.sessionId}`,
        null,
        sessionId,
        null,
        'critical',
      );
      return;
    }
    if (payload.status === 'succeeded') {
      const body = sessionTitle
        ? uiText(locale, 'notify.localDone.body', { title: sessionTitle })
        : uiText(locale, 'notify.localDone.bodyGeneric');
      this.notify(
        uiText(locale, 'notify.localDone.title'),
        body,
        'workbench',
        `local-done:${payload.sessionId}`,
        null,
        sessionId,
        null,
        'normal',
      );
      return;
    }
    if (payload.status !== 'failed') return;
    const reason = localSessionFailureReason(payload.error);
    const body = sessionTitle
      ? reason
        ? uiText(locale, 'notify.localFailed.body', { title: sessionTitle, reason })
        : uiText(locale, 'notify.localFailed.bodyWithTitle', { title: sessionTitle })
      : reason
        ? uiText(locale, 'notify.localFailed.bodyWithReason', { reason })
        : uiText(locale, 'notify.localFailed.bodyGeneric');
    this.notify(
      uiText(locale, 'notify.localFailed.title'),
      body,
      'workbench',
      `local-failed:${payload.sessionId}`,
      null,
      sessionId,
      null,
      'critical',
    );
  }

  /**
   * C1：数字员工待办 → 系统通知。文案只带「员工名 + 通用动作」——不含会话标题、
   * 工具名、审批预览或 prompt 正文（通知是锁屏可见面）。开关 / 静默 / 合并复用
   * 同一条 notify()：coalesceKey 按「员工会话 + kind」，5s 窗口内合并成一条。
   */
  notifyEmployeeAttention(notice: EmployeeAttentionNotice): void {
    const locale = this.locale();
    const copy = employeeAttentionCopy(locale, notice.kind, notice.employeeName);
    // C2：把「这条通知对应哪条会话」一起交给 notify()——点击时才定位得到。只做
    // 「非空字符串」这一层归一（不猜、不补）；长度/形状的细校验在主进程
    // window-manager 的 employee-focus-target.ts 收口，拿不到就按旧行为只切 Tab。
    const sessionId = typeof notice.sessionId === 'string' && notice.sessionId.trim() !== ''
      ? notice.sessionId
      : null;
    const urgency: NotifyUrgency = notice.kind === 'approval' ? 'critical' : 'normal';
    this.notify(
      copy.title,
      copy.body,
      'employee',
      employeeAttentionCoalesceKey(notice),
      null,
      null,
      sessionId,
      urgency,
    );
  }

  /** 单轮扫描 meta 目录：读终态 → 规则判断 → 通知。所有异常静默（通知
   *  是锦上添花，绝不因它打扰主流程）。 */
  private async scanMetaDir(): Promise<void> {
    if (!this.metaDir || !this.enabled) return;
    if (this.scanning) return; // NETOPT-F P3-1: 重入守卫
    this.scanning = true;
    try {
    const metaDir = this.metaDir;
    let names: string[];
    try {
      // NETOPT-F P3-4: readdir 同步改 fs.promises（配合异步解析，不阻塞主线程）
      names = (await fs.promises.readdir(metaDir)).filter((f) => f.endsWith('.json'));
    } catch {
      return; // 目录尚未创建（还没有任务跑过）——正常
    }
    const fresh = names.filter((f) => !this.knownFiles.has(f));
    // NETOPT-G P1-1: seenStatus 按本轮磁盘存在性懒清（history:clear / meta
    // TTL 清扫后回收死条目）——每轮都做（即使无 fresh，删除是外部动作）。
    this.seenStatus = pruneSeenByLiveFiles(this.seenStatus, new Set(names));
    if (fresh.length === 0) return;
    // NETOPT-E P3-3: 文件解析异步化（fs.promises + Promise.all）——同步
    // readFileSync 会阻塞 Electron 主线程；读坏（写入中途被扫到）返回 null、
    // 不入集合、下轮重看（与旧 for 循环语义一致）。
    const items = await Promise.all(
      fresh.map(async (f) => {
        try {
          return { file: f, raw: JSON.parse(await fs.promises.readFile(path.join(metaDir, f), 'utf-8')) };
        } catch {
          return null;
        }
      }),
    );
    const parsed = items.filter((x): x is { file: string; raw: unknown } => x !== null);
    // C-03：通知正文附耗时——从本轮读到的原始 meta 按 file 取 startTime/
    // endTime（TaskTerminalEvent 纯函数面不携带时间戳，notifier-rules.ts
    // 不在本文件所有权内改动，故在此旁路提取；敏感字段不读，见头注红线）。
    const durationByFile = new Map<string, number | null>(
      parsed.map((x) => [x.file, extractDurationMs(x.raw)]),
    );
    const exitCodeByFile = new Map<string, number | null>(
      parsed.map((x) => [x.file, extractExitCode(x.raw)]),
    );
    // NETOPT-G P1-1: 决策全部下沉到纯函数 decideScan（notifier-rules.ts，
    // selftest 钉死五例语义锁）——本类只做 I/O 与弹窗。firstScanDone 的
    // 置位/复位仍在本类（生命周期状态，非决策）。
    const decision = decideScan(
      parsed,
      this.seenStatus,
      this.knownFiles,
      !this.firstScanDone,
    );
    this.seenStatus = decision.newSeen;
    this.knownFiles = decision.newKnown;
    for (const c of decision.toNotify) {
      // F-27：标题/正文随界面语言走（原硬编码中文；耗时/退出码后缀同表）。
      const locale = this.locale();
      const title = c.event.status === 'success'
        ? uiText(locale, 'notify.taskSuccess.title')
        : uiText(locale, 'notify.taskFailed.title');
      const durationMs = durationByFile.get(c.file);
      // R31：taskName 已在 summarizeExecMeta 过敏感闸；进正文前再兜底一次，
      // 命中即回落白名单校验过的 executionId（安全值）。
      let body = hasSensitiveTitleContent(c.event.taskName)
        ? c.event.executionId
        : c.event.taskName;
      if (durationMs != null) {
        body += ` · ${uiText(locale, 'notify.task.durationSuffix', { duration: formatDuration(durationMs) })}`;
      }
      // V4-4（X-04）：失败通知附退出码（有值才附）——通知不再是无线索死胡同
      if (c.event.status !== 'success') {
        const exitCode = exitCodeByFile.get(c.file);
        if (exitCode != null) {
          body += ` · ${uiText(locale, 'notify.task.exitCodeSuffix', { code: exitCode })}`;
        }
      }
      // 同类 5s 合并：同一任务（回落 executionId）+ 同一终态在窗口内复用通知。
      const coalesceKey = notifyCoalesceKey({
        taskId: c.event.taskId,
        executionId: c.event.executionId,
        status: c.event.status,
      });
      // T1：合并桶随事件保留深链字段（只取四个安全元数据，走主进程白名单归一）。
      // 点击时读桶里**最新一次**事件的载荷，不沿用第一次弹窗时的闭包。
      const deepLink = normalizeHistoryNotificationLink({
        executionId: c.event.executionId,
        taskId: c.event.taskId,
        taskName: c.event.taskName,
        status: c.event.status,
      });
      const urgency: NotifyUrgency = c.event.status === 'success' ? 'normal' : 'critical';
      this.notify(title, body, 'history', coalesceKey, deepLink, null, null, urgency);
    }
    } finally {
      this.scanning = false;
      // NETOPT-F P2-1: 无论首轮是空扫/异常/正常，一轮结束后标记完成——
      // 下一轮开始以 normal 路径通知新任务。
      this.firstScanDone = true;
    }
  }

  /** 弹系统通知。开关关闭 / 静默时段 / 系统不支持 / 权限缺失时静默跳过。
   *  target 决定点击路由（C-03）：'history' 打开历史窗口（任务终态通知，
   *  回调缺省回落状态窗口）；'status' 聚焦状态窗口（离线等状态类通知）。
   *  coalesceKey 给出时，5s 窗口内同类通知复用同一条原生通知更新正文；
   *  deepLink 随合并桶保留，点击时带给渲染层落到具体执行（T1）。
   *  workbenchSessionId / employeeSessionId 同样随合并桶保留最新值：点击必须落到
   *  用户刚看到的那次执行 / 那条会话（T1 / R24 / C2）。 */
  private notify(
    title: string,
    body: string,
    target: NotifyTarget = 'status',
    coalesceKey?: string,
    deepLink: HistoryOpenPayload = null,
    workbenchSessionId: string | null = null,
    employeeSessionId: string | null = null,
    urgency: NotifyUrgency = 'normal',
  ): void {
    if (!this.enabled) return;
    const nowMs = Date.now();
    // 静默时段：任务终态 / 离线 / 更新提示一并抑制（坏时刻 fail-open，见规则层）。
    if (this.quietHoursEnabled && inQuietHours(new Date(nowMs), this.quietStart, this.quietEnd)) {
      log.debug('notify suppressed by quiet hours');
      return;
    }
    // P1 #8：主进程专注/勿扰模式（含到点自动到期重置为 all）。
    const focusVerdict = shouldSuppressForFocusMode(
      this.focusMode,
      this.focusUntilMs,
      urgency,
      nowMs,
    );
    if (focusVerdict.expired) {
      this.expireFocusModeIfNeeded(nowMs);
    } else if (focusVerdict.suppressed) {
      log.debug(`notify suppressed by focus mode (${this.focusMode})`);
      return;
    }
    this.pruneCoalesced(nowMs);
    try {
      if (!Notification.isSupported()) {
        this.recordFailure('not-supported');
        log.debug('notify skipped (not supported)');
        return;
      }
      // 同类合并：窗口内已有同 key 通知 → 更新标题/正文与时间戳，不另弹一条。
      if (coalesceKey) {
        const existing = this.coalesced.get(coalesceKey);
        if (existing && shouldReuseCoalesce(existing.lastAt, nowMs)) {
          existing.notification.title = title;
          existing.notification.body = body;
          existing.lastAt = nowMs;
          // 合并桶保留最新事件的深链：点击必须落到用户刚看到的那次执行。
          existing.deepLink = deepLink;
          // R24：工作台同类合并也保留最新会话（点击必须定位到刚看到的那条）。
          existing.workbenchSessionId = workbenchSessionId;
          // C2：员工同类合并同理——保留最新会话，点击落到刚看到的那条。
          existing.employeeSessionId = employeeSessionId;
          existing.notification.show();
          // 合并路径也是一次成功展示：清除降级提示（同首弹路径）。
          this.lastFailure = null;
          // R30：日志只记通用通知标题（uiText 静态文案）——绝不记 body / 会话标题 / goal。
          log.info(`notify coalesced: ${title}`);
          return;
        }
      }
      const n = new Notification({ title, body, silent: false });
      n.on('click', () => {
        if (target === 'workbench' && this.onOpenWorkbenchCallback) {
          // 点击事件发生在合并窗口内多次更新之后——从桶里现取最新 sessionId。
          const latest = (coalesceKey ? this.coalesced.get(coalesceKey)?.workbenchSessionId : undefined) ?? workbenchSessionId;
          const callback = this.onOpenWorkbenchCallback;
          // 无参老回调忽略实参；带参回调按 payload 定位具体会话。
          callback({ sessionId: latest ?? '' });
          return;
        }
        if (target === 'history' && this.onOpenHistory) {
          // 点击事件可能发生在合并窗口内多次更新之后——从桶里现取最新载荷。
          const payload = (coalesceKey ? this.coalesced.get(coalesceKey)?.deepLink : null) ?? deepLink;
          this.onOpenHistory(payload ?? undefined);
          return;
        }
        if (target === 'employee' && this.onOpenEmployeeCallback) {
          // C1：数字员工待审批通知 → 主窗数字员工 Tab（index.ts 注入）。
          // C2：点击事件可能发生在合并窗口内多次更新之后——从桶里现取最新 sessionId；
          // 取不到就按**零实参**调用，老的无参回调行为完全不变。
          const latest = (coalesceKey ? this.coalesced.get(coalesceKey)?.employeeSessionId : null) ?? employeeSessionId;
          const callback = this.onOpenEmployeeCallback;
          if (latest) callback({ sessionId: latest });
          else callback();
          return;
        }
        this.onOpenStatus?.();
      });
      n.show();
      if (coalesceKey) {
        this.coalesced.set(coalesceKey, { notification: n, lastAt: nowMs, deepLink, workbenchSessionId, employeeSessionId });
      }
      // 真的弹出来了：清除降级提示（权限/服务恢复后设置页不应继续报不可用）。
      this.lastFailure = null;
      // R30：只记通用通知标题（uiText 静态文案），不记 body / 会话标题 / goal。
      log.info(`notify: ${title}`);
    } catch {
      // Linux 无 libnotify / Windows 通知服务异常等——记录降级状态供设置页展示
      // （TR-08：旧实现只落日志，用户以为通知开启却收不到）。
      this.recordFailure('show-failed');
      // R30：异常原文可能含路径/驱动细节，只记稳定原因码，不落 error.message。
      log.warn('notify failed (show-failed)');
    }
  }

  /** 清出已超出合并窗口的桶条目（懒清，避免长时间挂机后 Map 无界增长）。 */
  private pruneCoalesced(nowMs: number): void {
    for (const [key, entry] of this.coalesced) {
      if (nowMs - entry.lastAt > NOTIFY_COALESCE_WINDOW_MS) this.coalesced.delete(key);
    }
  }
}
