/**
 * INNOV-12 · 桌面端专注防打扰 + 审批分级穿透规则引擎（Smart Approval Focus Filter）。
 *
 * 设计目标：
 * - 深度写代码期间屏蔽低优先级噪音通知，同时保证生产高危审批、危险工具调用、
 *   临近超时（<10 分钟）审批与全局 Kill-Switch 绝不漏接；
 * - 支持三档专注模式（`all` / `critical_only` / `silent_digest`）与定时专注窗口
 *   （30m / 60m / 120m 到期自动恢复 `all`）；
 * - 纯判定函数 `evaluateNotificationBreakthrough(event, config, nowMs)` 零副作用、
 *   时间可注入、容错完备，并配套容错本地持久化与静默摘要聚合器。
 */

export const FOCUS_FILTER_STORAGE_KEY = 'acf.desktop.approvalFocusFilter.v1';
export const FOCUS_FILTER_STORAGE_VERSION = 1;

export type FocusFilterMode = 'all' | 'critical_only' | 'silent_digest';

export const FOCUS_FILTER_MODES: readonly FocusFilterMode[] = [
  'all',
  'critical_only',
  'silent_digest',
] as const;

export type FocusDurationMinutes = 30 | 60 | 120;

export const FOCUS_DURATION_PRESETS: readonly FocusDurationMinutes[] = [
  30,
  60,
  120,
] as const;

export const DEFAULT_FOCUS_DURATION_MINUTES: FocusDurationMinutes = 60;
export const DEFAULT_EXPIRING_SOON_THRESHOLD_MS = 10 * 60 * 1000;
export const MAX_EXPIRING_SOON_THRESHOLD_MS = 24 * 60 * 60 * 1000;
export const MAX_FOCUS_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_DIGEST_ITEMS = 100;

export type FocusLocale = 'zh' | 'en';

export type FocusNotificationKind =
  | 'approval'
  | 'release'
  | 'kill_switch'
  | 'stalled'
  | 'proactive'
  | 'summary'
  | 'system'
  | 'info';

export type CriticalBreakthroughReason =
  | 'global_kill_switch'
  | 'p0_production_release'
  | 'dangerous_tool'
  | 'expiring_soon_approval';

export type BreakthroughReason =
  | 'mode_all'
  | 'focus_window_expired'
  | CriticalBreakthroughReason
  | 'filtered_non_critical'
  | 'silent_digest_active';

export type NotificationBucket = 'popup' | 'critical_popup' | 'silent_digest';

export interface FocusNotificationEvent {
  id?: string;
  kind?: FocusNotificationKind;
  title?: string;
  /** 事件/发布优先级（例如 'P0' / 'P1' / 'P2'） */
  priority?: string | null;
  /** 目标环境（例如 'production' / 'prod' / 'staging' / 'dev'） */
  environment?: string | null;
  /** 显式生产环境标识（优先于 environment/tags 推断） */
  isProduction?: boolean;
  /** 显式标记为 P0 生产发布事件 */
  isP0ProductionRelease?: boolean;
  /** 工具权限分层（'read' | 'write' | 'dangerous' 等） */
  toolTier?: string | null;
  /** 审批或工具风险等级（'low' | 'medium' | 'high' | 'dangerous' 等） */
  riskLevel?: string | null;
  /** 显式标记为 dangerous 级高危工具 */
  dangerous?: boolean;
  /** 审批过期时间（ISO 字符串或 epoch 毫秒） */
  expiresAt?: string | number | null;
  /** 审批剩余毫秒数（已计算好时优先于 expiresAt） */
  remainingMs?: number | null;
  /** 审批原始状态（仅待处理/未提供时判定临期，终态不再穿透） */
  status?: string | null;
  /** 显式标记为全局 Kill-Switch 紧急熔断 */
  isGlobalKillSwitch?: boolean;
  /** Kill-Switch 作用域：'global' 穿透，'project' 不视为全局 */
  killSwitchScope?: 'global' | 'project' | 'none' | null;
  /** 附加语义标签（如 ['production', 'release']） */
  tags?: readonly string[] | null;
}

export interface FocusFilterConfig {
  mode: FocusFilterMode;
  /** 定时专注窗口到期时间戳（ms）；null 表示不限时或处于 all 模式 */
  expiresAtMs: number | null;
  /** 选定的定时档位（30 / 60 / 120 分钟）；未设定时为 null */
  durationMinutes: FocusDurationMinutes | null;
  /** 审批临期穿透阈值（ms，默认 10 分钟 = 600_000） */
  expiringSoonThresholdMs: number;
  /** 最近一次更新时间（ms） */
  updatedAtMs: number;
}

export interface EffectiveFocusResolution {
  config: FocusFilterConfig;
  /** 是否在本次解析中因窗口到期自动恢复为 all */
  expiredRecovered: boolean;
  /** 自动恢复前的专注模式；未恢复时为 null */
  recoveredFromMode: Exclude<FocusFilterMode, 'all'> | null;
  /** 定时窗口剩余毫秒数；无定时窗口时为 null，已到期时为 0 */
  remainingWindowMs: number | null;
}

export interface NotificationBreakthroughDecision {
  shouldPopup: boolean;
  reason: BreakthroughReason;
  bucket: NotificationBucket;
  effectiveMode: FocusFilterMode;
  expiredRecovered: boolean;
  matchedCriticalReasons: readonly CriticalBreakthroughReason[];
  remainingApprovalMs: number | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface SilentDigestItem {
  id: string;
  kind: FocusNotificationKind;
  title: string;
  receivedAtMs: number;
  critical: boolean;
  criticalReason: CriticalBreakthroughReason | null;
}

export interface SilentDigestState {
  items: readonly SilentDigestItem[];
  totalSuppressed: number;
  criticalSuppressed: number;
}

export interface ApplyFocusModeOptions {
  durationMinutes?: FocusDurationMinutes | null;
  nowMs?: number;
}

export interface FocusModeCopy {
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

export const FOCUS_MODE_COPY: Readonly<
  Record<FocusLocale, Readonly<Record<FocusFilterMode, FocusModeCopy>>>
> = {
  zh: {
    all: {
      label: '全部提醒',
      shortLabel: '全部提醒',
      description: '所有审批、任务与系统通知按默认规则实时弹出提醒。',
    },
    critical_only: {
      label: '仅高危穿透',
      shortLabel: '高危穿透',
      description:
        '仅 P0 生产发布、dangerous 工具、<10 分钟临期审批与全局 Kill-Switch 穿透提醒，其余静默聚合进角标。',
    },
    silent_digest: {
      label: '全静默聚合',
      shortLabel: '全静默',
      description: '全量通知静默聚合进角标，不打断当前专注，定时窗口结束自动恢复全部提醒。',
    },
  },
  en: {
    all: {
      label: 'All Alerts',
      shortLabel: 'All Alerts',
      description: 'Deliver all approvals, task updates, and system alerts normally.',
    },
    critical_only: {
      label: 'Critical Only',
      shortLabel: 'Critical Only',
      description:
        'Only P0 prod releases, dangerous tools, <10m expiring approvals, and global Kill-Switch break through.',
    },
    silent_digest: {
      label: 'Silent Digest',
      shortLabel: 'Silent Digest',
      description:
        'Suppress all popups into the digest badge and auto-recover when the focus timer ends.',
    },
  },
};

const VALID_MODE_SET = new Set<string>(FOCUS_FILTER_MODES);
const VALID_DURATION_SET = new Set<number>(FOCUS_DURATION_PRESETS);

const PROD_ENV_SET = new Set<string>(['prod', 'production', 'prd']);
const PROD_TAG_SET = new Set<string>([
  'prod',
  'production',
  'prd',
  'p0-release',
  'production-release',
  'prod-release',
]);
const TERMINAL_APPROVAL_STATUS_SET = new Set<string>([
  'granted',
  'approved',
  'denied',
  'rejected',
  'expired',
  'revoked',
  'consumed',
  'cancelled',
  'canceled',
  'resolved',
  'closed',
]);
const NON_APPROVAL_KINDS = new Set<FocusNotificationKind>([
  'proactive',
  'summary',
  'info',
  'system',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeLower(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function safeNow(nowMs?: number): number {
  return typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function isFocusFilterMode(value: unknown): value is FocusFilterMode {
  return typeof value === 'string' && VALID_MODE_SET.has(value);
}

export function isFocusDurationMinutes(value: unknown): value is FocusDurationMinutes {
  return typeof value === 'number' && VALID_DURATION_SET.has(value);
}

export function getNextFocusMode(mode: FocusFilterMode): FocusFilterMode {
  if (mode === 'all') return 'critical_only';
  if (mode === 'critical_only') return 'silent_digest';
  return 'all';
}

export function createDefaultFocusFilterConfig(nowMs?: number): FocusFilterConfig {
  return {
    mode: 'all',
    expiresAtMs: null,
    durationMinutes: null,
    expiringSoonThresholdMs: DEFAULT_EXPIRING_SOON_THRESHOLD_MS,
    updatedAtMs: safeNow(nowMs),
  };
}

function sanitizeThresholdMs(value: unknown): number {
  if (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= MAX_EXPIRING_SOON_THRESHOLD_MS
  ) {
    return Math.floor(value);
  }
  return DEFAULT_EXPIRING_SOON_THRESHOLD_MS;
}

/**
 * 容错归一任意输入配置：确保字段类型合法、越界值自动回落安全默认值。
 */
export function normalizeFocusFilterConfig(
  raw: unknown,
  nowMs?: number,
): FocusFilterConfig {
  const now = safeNow(nowMs);
  if (!isRecord(raw)) {
    return createDefaultFocusFilterConfig(now);
  }

  const mode: FocusFilterMode = isFocusFilterMode(raw.mode) ? raw.mode : 'all';
  const expiringSoonThresholdMs = sanitizeThresholdMs(raw.expiringSoonThresholdMs);
  const updatedAtMs =
    typeof raw.updatedAtMs === 'number' && Number.isFinite(raw.updatedAtMs) && raw.updatedAtMs >= 0
      ? raw.updatedAtMs
      : now;

  if (mode === 'all') {
    return {
      mode: 'all',
      expiresAtMs: null,
      durationMinutes: null,
      expiringSoonThresholdMs,
      updatedAtMs,
    };
  }

  let expiresAtMs: number | null = null;
  if (
    typeof raw.expiresAtMs === 'number' &&
    Number.isFinite(raw.expiresAtMs) &&
    raw.expiresAtMs > 0
  ) {
    // 防止异常配置把到期时间设为数十年后导致无法自动退出
    expiresAtMs = Math.min(raw.expiresAtMs, now + MAX_FOCUS_WINDOW_MS);
  }

  const durationMinutes: FocusDurationMinutes | null =
    expiresAtMs !== null && isFocusDurationMinutes(raw.durationMinutes)
      ? raw.durationMinutes
      : null;

  return {
    mode,
    expiresAtMs,
    durationMinutes,
    expiringSoonThresholdMs,
    updatedAtMs,
  };
}

/**
 * 结合当前时间戳 `nowMs` 解析实际生效配置；若定时专注窗口已到期，自动恢复为 `all`。
 */
export function resolveEffectiveFocusConfig(
  config: Partial<FocusFilterConfig> | null | undefined,
  nowMs?: number,
): EffectiveFocusResolution {
  const now = safeNow(nowMs);
  const normalized = normalizeFocusFilterConfig(config, now);

  if (normalized.mode !== 'all' && normalized.expiresAtMs !== null) {
    if (now >= normalized.expiresAtMs) {
      return {
        config: {
          mode: 'all',
          expiresAtMs: null,
          durationMinutes: null,
          expiringSoonThresholdMs: normalized.expiringSoonThresholdMs,
          updatedAtMs: now,
        },
        expiredRecovered: true,
        recoveredFromMode: normalized.mode,
        remainingWindowMs: 0,
      };
    }

    return {
      config: normalized,
      expiredRecovered: false,
      recoveredFromMode: null,
      remainingWindowMs: normalized.expiresAtMs - now,
    };
  }

  return {
    config: normalized,
    expiredRecovered: false,
    recoveredFromMode: null,
    remainingWindowMs: null,
  };
}

export function getRemainingFocusWindowMs(
  config: Partial<FocusFilterConfig> | null | undefined,
  nowMs?: number,
): number | null {
  return resolveEffectiveFocusConfig(config, nowMs).remainingWindowMs;
}

/**
 * 启动定时专注窗口（30m / 60m / 120m 到期自动恢复 `all`）。
 */
export function startFocusWindow(
  config: Partial<FocusFilterConfig> | null | undefined,
  mode: FocusFilterMode,
  durationMinutes: FocusDurationMinutes,
  nowMs?: number,
): FocusFilterConfig {
  const now = safeNow(nowMs);
  const base = normalizeFocusFilterConfig(config, now);

  if (mode === 'all') {
    return {
      ...base,
      mode: 'all',
      expiresAtMs: null,
      durationMinutes: null,
      updatedAtMs: now,
    };
  }

  const safeDuration: FocusDurationMinutes = isFocusDurationMinutes(durationMinutes)
    ? durationMinutes
    : DEFAULT_FOCUS_DURATION_MINUTES;

  return {
    ...base,
    mode,
    durationMinutes: safeDuration,
    expiresAtMs: now + safeDuration * 60_000,
    updatedAtMs: now,
  };
}

/**
 * 切换专注模式：
 * - 切到 `all` 时立即清空定时窗口；
 * - 切到 `silent_digest` 且未显式指定 `durationMinutes` 时，默认开启 60m 定时窗口以保证定时退出；
 * - 切到 `critical_only` 时支持定时窗口（30/60/120m）或不限时（`durationMinutes: null`）。
 */
export function applyFocusMode(
  config: Partial<FocusFilterConfig> | null | undefined,
  mode: FocusFilterMode,
  options: ApplyFocusModeOptions = {},
): FocusFilterConfig {
  const now = safeNow(options.nowMs);
  const base = normalizeFocusFilterConfig(config, now);

  if (mode === 'all') {
    return {
      ...base,
      mode: 'all',
      expiresAtMs: null,
      durationMinutes: null,
      updatedAtMs: now,
    };
  }

  if (options.durationMinutes === null) {
    return {
      ...base,
      mode,
      expiresAtMs: null,
      durationMinutes: null,
      updatedAtMs: now,
    };
  }

  if (isFocusDurationMinutes(options.durationMinutes)) {
    return startFocusWindow(base, mode, options.durationMinutes, now);
  }

  if (mode === 'silent_digest') {
    const fallbackDuration = base.durationMinutes ?? DEFAULT_FOCUS_DURATION_MINUTES;
    return startFocusWindow(base, mode, fallbackDuration, now);
  }

  return {
    ...base,
    mode: 'critical_only',
    expiresAtMs: null,
    durationMinutes: null,
    updatedAtMs: now,
  };
}

/**
 * 一键循环切换三档模式：`all -> critical_only -> silent_digest -> all`。
 * 若当前配置已过期，会先视为已自动恢复 `all`，再进入 `critical_only`。
 */
export function cycleFocusMode(
  config: Partial<FocusFilterConfig> | null | undefined,
  nowMs?: number,
  defaultDurationMinutes: FocusDurationMinutes = DEFAULT_FOCUS_DURATION_MINUTES,
): FocusFilterConfig {
  const now = safeNow(nowMs);
  const resolved = resolveEffectiveFocusConfig(config, now);
  const nextMode = getNextFocusMode(resolved.config.mode);

  if (nextMode === 'all') {
    return applyFocusMode(resolved.config, 'all', { nowMs: now });
  }

  const chosenDuration = resolved.config.durationMinutes ?? defaultDurationMinutes;
  return startFocusWindow(resolved.config, nextMode, chosenDuration, now);
}

// ── 高危穿透规则判定（纯函数） ─────────────────────────────────────────────────

function isGlobalKillSwitchEvent(event: FocusNotificationEvent): boolean {
  if (event.isGlobalKillSwitch === true) return true;
  const scope = normalizeLower(event.killSwitchScope);
  if (scope === 'global') return true;
  if (event.kind === 'kill_switch' && scope !== 'project' && scope !== 'none') {
    return true;
  }
  return false;
}

function isProductionContext(event: FocusNotificationEvent): boolean {
  if (event.isProduction === false) return false;
  if (event.isProduction === true) return true;

  const env = normalizeLower(event.environment);
  if (env) {
    return PROD_ENV_SET.has(env);
  }

  if (Array.isArray(event.tags)) {
    for (const tag of event.tags) {
      if (PROD_TAG_SET.has(normalizeLower(tag))) {
        return true;
      }
    }
  }

  return false;
}

function isP0ProductionReleaseEvent(event: FocusNotificationEvent): boolean {
  if (event.isP0ProductionRelease === true) return true;
  const priority = normalizeLower(event.priority);
  if (priority !== 'p0') return false;
  return isProductionContext(event);
}

function isDangerousToolEvent(event: FocusNotificationEvent): boolean {
  if (event.dangerous === true) return true;
  if (normalizeLower(event.toolTier) === 'dangerous') return true;
  if (normalizeLower(event.riskLevel) === 'dangerous') return true;
  return false;
}

function parseApprovalRemainingMs(
  event: FocusNotificationEvent,
  nowMs: number,
): number | null {
  if (typeof event.remainingMs === 'number' && Number.isFinite(event.remainingMs)) {
    return event.remainingMs;
  }
  if (typeof event.expiresAt === 'number' && Number.isFinite(event.expiresAt)) {
    return event.expiresAt - nowMs;
  }
  if (typeof event.expiresAt === 'string') {
    const trimmed = event.expiresAt.trim();
    if (trimmed.length > 0) {
      const parsed = Date.parse(trimmed);
      if (Number.isFinite(parsed)) {
        return parsed - nowMs;
      }
    }
  }
  return null;
}

function isOpenApprovalEvent(event: FocusNotificationEvent): boolean {
  const status = normalizeLower(event.status);
  if (status && TERMINAL_APPROVAL_STATUS_SET.has(status)) {
    return false;
  }
  if (event.kind === 'approval') return true;
  if (event.kind !== undefined && NON_APPROVAL_KINDS.has(event.kind)) {
    return false;
  }
  return event.expiresAt != null || event.remainingMs != null;
}

function collectCriticalReasons(
  event: FocusNotificationEvent,
  nowMs: number,
  thresholdMs: number,
): {
  reasons: CriticalBreakthroughReason[];
  remainingApprovalMs: number | null;
} {
  const reasons: CriticalBreakthroughReason[] = [];
  const openApproval = isOpenApprovalEvent(event);
  const remainingApprovalMs = openApproval ? parseApprovalRemainingMs(event, nowMs) : null;

  if (isGlobalKillSwitchEvent(event)) {
    reasons.push('global_kill_switch');
  }
  if (isP0ProductionReleaseEvent(event)) {
    reasons.push('p0_production_release');
  }
  if (isDangerousToolEvent(event)) {
    reasons.push('dangerous_tool');
  }
  if (
    openApproval &&
    remainingApprovalMs !== null &&
    remainingApprovalMs > 0 &&
    remainingApprovalMs < thresholdMs
  ) {
    reasons.push('expiring_soon_approval');
  }

  return { reasons, remainingApprovalMs };
}

/**
 * 纯判定函数：根据事件属性、专注模式配置与当前时间戳 `nowMs`，
 * 决定是否弹窗穿透、原因与目标聚合桶 `{ shouldPopup, reason, bucket }`。
 */
export function evaluateNotificationBreakthrough(
  event: FocusNotificationEvent | null | undefined,
  config: Partial<FocusFilterConfig> | null | undefined,
  nowMs?: number,
): NotificationBreakthroughDecision {
  const now = safeNow(nowMs);
  const safeEvent: FocusNotificationEvent = isRecord(event) ? event : {};
  const resolved = resolveEffectiveFocusConfig(config, now);
  const { reasons: matchedCriticalReasons, remainingApprovalMs } = collectCriticalReasons(
    safeEvent,
    now,
    resolved.config.expiringSoonThresholdMs,
  );

  if (resolved.expiredRecovered) {
    return {
      shouldPopup: true,
      reason: 'focus_window_expired',
      bucket: 'popup',
      effectiveMode: 'all',
      expiredRecovered: true,
      matchedCriticalReasons,
      remainingApprovalMs,
    };
  }

  if (resolved.config.mode === 'all') {
    return {
      shouldPopup: true,
      reason: 'mode_all',
      bucket: 'popup',
      effectiveMode: 'all',
      expiredRecovered: false,
      matchedCriticalReasons,
      remainingApprovalMs,
    };
  }

  if (resolved.config.mode === 'critical_only') {
    const primaryReason = matchedCriticalReasons[0];
    if (primaryReason) {
      return {
        shouldPopup: true,
        reason: primaryReason,
        bucket: 'critical_popup',
        effectiveMode: 'critical_only',
        expiredRecovered: false,
        matchedCriticalReasons,
        remainingApprovalMs,
      };
    }

    return {
      shouldPopup: false,
      reason: 'filtered_non_critical',
      bucket: 'silent_digest',
      effectiveMode: 'critical_only',
      expiredRecovered: false,
      matchedCriticalReasons,
      remainingApprovalMs,
    };
  }

  // silent_digest：全静默仅聚合进角标，定时退出
  return {
    shouldPopup: false,
    reason: 'silent_digest_active',
    bucket: 'silent_digest',
    effectiveMode: 'silent_digest',
    expiredRecovered: false,
    matchedCriticalReasons,
    remainingApprovalMs,
  };
}

// ── 静默聚合器（纯函数） ───────────────────────────────────────────────────────

export function createEmptySilentDigestState(): SilentDigestState {
  return {
    items: [],
    totalSuppressed: 0,
    criticalSuppressed: 0,
  };
}

/**
 * 将判定为 `silent_digest` 的通知按 id 去重并合入静默角标摘要列表。
 */
export function appendSilentDigestItem(
  state: SilentDigestState,
  event: FocusNotificationEvent,
  decision: NotificationBreakthroughDecision,
  nowMs?: number,
  maxItems: number = MAX_DIGEST_ITEMS,
): SilentDigestState {
  if (decision.bucket !== 'silent_digest') {
    return state;
  }

  const now = safeNow(nowMs);
  const limit = Number.isFinite(maxItems) && maxItems > 0 ? Math.floor(maxItems) : MAX_DIGEST_ITEMS;
  const criticalReason = decision.matchedCriticalReasons[0] ?? null;
  const critical = criticalReason !== null;
  const rawId = typeof event.id === 'string' && event.id.trim().length > 0 ? event.id.trim() : null;
  const id = rawId ?? `digest-${now}-${state.totalSuppressed + 1}`;
  const title =
    typeof event.title === 'string' && event.title.trim().length > 0
      ? event.title.trim()
      : id;
  const kind: FocusNotificationKind = event.kind ?? 'info';

  const existingIdx = rawId ? state.items.findIndex((item) => item.id === rawId) : -1;
  const nextItem: SilentDigestItem = {
    id,
    kind,
    title,
    receivedAtMs: now,
    critical,
    criticalReason,
  };

  if (existingIdx >= 0) {
    const prev = state.items[existingIdx];
    const nextItems = state.items.slice();
    nextItems[existingIdx] = nextItem;
    const criticalDelta = (critical ? 1 : 0) - (prev.critical ? 1 : 0);
    return {
      items: nextItems,
      totalSuppressed: state.totalSuppressed,
      criticalSuppressed: Math.max(0, state.criticalSuppressed + criticalDelta),
    };
  }

  const combined = [nextItem, ...state.items];
  const bounded = combined.length > limit ? combined.slice(0, limit) : combined;
  return {
    items: bounded,
    totalSuppressed: state.totalSuppressed + 1,
    criticalSuppressed: state.criticalSuppressed + (critical ? 1 : 0),
  };
}

// ── 倒计时与角标格式化 ─────────────────────────────────────────────────────────

/**
 * 将剩余毫秒格式化为紧凑等宽倒计时文案：
 * - `< 1 小时` → `MM:SS`（例如 `29:45`、`09:59`）
 * - `>= 1 小时` → `Hh MMm`（例如 `1h 00m`、`2h 00m`）
 * - `<= 0` → `00:00`
 */
export function formatFocusCountdown(remainingMs: number | null): string | null {
  if (remainingMs === null || !Number.isFinite(remainingMs)) return null;
  if (remainingMs <= 0) return '00:00';

  const totalSeconds = Math.ceil(remainingMs / 1000);
  if (totalSeconds >= 3600) {
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    return `${hours}h ${pad2(minutes)}m`;
  }

  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${pad2(minutes)}:${pad2(seconds)}`;
}

export function formatSuppressedBadgeCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '0';
  const whole = Math.floor(count);
  return whole > 99 ? '99+' : String(whole);
}

// ── 持久化容错读写 ─────────────────────────────────────────────────────────────

interface PersistedFocusFilterPayload {
  version: number;
  mode: FocusFilterMode;
  expiresAtMs: number | null;
  durationMinutes: FocusDurationMinutes | null;
  expiringSoonThresholdMs: number;
  updatedAtMs: number;
}

function resolveDefaultStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined') return null;
    const candidate = window.localStorage;
    if (
      candidate &&
      typeof candidate.getItem === 'function' &&
      typeof candidate.setItem === 'function'
    ) {
      return candidate;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 从本地存储容错读取专注配置：
 * - 存储不可用 / `getItem` 抛错 / JSON 损坏 / 版本不匹配 / 字段脏值时，全部安全回落默认 `all`；
 * - 若持久化中的定时专注窗口在读取时已到期，自动恢复为 `all`。
 */
export function loadFocusFilterConfig(
  storage?: StorageLike | null,
  nowMs?: number,
): FocusFilterConfig {
  const now = safeNow(nowMs);
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (!target) {
    return createDefaultFocusFilterConfig(now);
  }

  let rawText: string | null = null;
  try {
    rawText = target.getItem(FOCUS_FILTER_STORAGE_KEY);
  } catch {
    return createDefaultFocusFilterConfig(now);
  }

  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    return createDefaultFocusFilterConfig(now);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return createDefaultFocusFilterConfig(now);
  }

  if (!isRecord(parsed)) {
    return createDefaultFocusFilterConfig(now);
  }

  if (
    parsed.version !== undefined &&
    parsed.version !== FOCUS_FILTER_STORAGE_VERSION
  ) {
    return createDefaultFocusFilterConfig(now);
  }

  return resolveEffectiveFocusConfig(parsed as Partial<FocusFilterConfig>, now).config;
}

/**
 * 容错写入专注配置到本地存储：配额超限或隐私模式禁用时返回 `false`，绝不抛异常。
 */
export function saveFocusFilterConfig(
  config: Partial<FocusFilterConfig>,
  storage?: StorageLike | null,
  nowMs?: number,
): boolean {
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (!target) return false;

  const normalized = normalizeFocusFilterConfig(config, nowMs);
  const payload: PersistedFocusFilterPayload = {
    version: FOCUS_FILTER_STORAGE_VERSION,
    mode: normalized.mode,
    expiresAtMs: normalized.expiresAtMs,
    durationMinutes: normalized.durationMinutes,
    expiringSoonThresholdMs: normalized.expiringSoonThresholdMs,
    updatedAtMs: normalized.updatedAtMs,
  };

  try {
    target.setItem(FOCUS_FILTER_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function clearFocusFilterConfig(storage?: StorageLike | null): boolean {
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (!target) return false;

  try {
    if (typeof target.removeItem === 'function') {
      target.removeItem(FOCUS_FILTER_STORAGE_KEY);
      return true;
    }
    target.setItem(
      FOCUS_FILTER_STORAGE_KEY,
      JSON.stringify({
        version: FOCUS_FILTER_STORAGE_VERSION,
        ...createDefaultFocusFilterConfig(),
      }),
    );
    return true;
  } catch {
    return false;
  }
}
