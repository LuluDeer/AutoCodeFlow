// ALLOW: Wave 44–58 功能与测试集中本文件（FocusFilterPill@L200 函数体 405 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * INNOV-12 · 桌面端专注防打扰状态胶囊（FocusFilterPill）。
 *
 * 交互与视觉契约：
 * - 紧凑状态胶囊：一键循环切换三档专注模式（`all` → `critical_only` → `silent_digest` → `all`），
 *   同屏展示剩余专注倒计时（等宽数字 `tabular-nums`）与被静默聚合的消息数角标；
 * - 附带轻量 Popover 面板，可直选模式或一键设定 30m / 60m / 120m 定时专注窗口；
 * - 严守桌面端设计系统守卫：仅依赖本地 Radix UI 封装与 lucide-react，使用定向颜色过渡与
 *   `globals.css` 语义令牌，并显式支持 `prefers-reduced-motion`。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  Check,
  ChevronDown,
  Clock,
  Inbox,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import { getRendererLocale } from '../i18n';
import {
  Badge,
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  StatusDot,
  cn,
  type StatusTone,
} from '../ui';
import {
  DEFAULT_FOCUS_DURATION_MINUTES,
  FOCUS_DURATION_PRESETS,
  FOCUS_FILTER_MODES,
  FOCUS_MODE_COPY,
  applyFocusMode,
  cycleFocusMode,
  formatFocusCountdown,
  formatSuppressedBadgeCount,
  loadFocusFilterConfig,
  normalizeFocusFilterConfig,
  resolveEffectiveFocusConfig,
  saveFocusFilterConfig,
  startFocusWindow,
  type FocusDurationMinutes,
  type FocusFilterConfig,
  type FocusFilterMode,
  type FocusLocale,
  type StorageLike,
} from '../utils/approval-focus-filter';

export type FocusFilterPillLocale = FocusLocale;

export type FocusConfigChangeSource =
  | 'cycle'
  | 'select_mode'
  | 'select_duration'
  | 'reset'
  | 'timer_expired';

export interface FocusConfigChangeMeta {
  source: FocusConfigChangeSource;
  previousMode: FocusFilterMode;
}

export interface FocusFilterPillProps {
  /** 受控专注配置；省略时由组件自动从本地存储恢复并维护内部状态 */
  config?: FocusFilterConfig;
  /** 非受控模式下当本地存储为空时使用的初始配置覆盖 */
  defaultConfig?: Partial<FocusFilterConfig>;
  /** 配置变更回调（切换模式、选择定时窗口或定时自动恢复 all 时触发） */
  onConfigChange?: (nextConfig: FocusFilterConfig, meta: FocusConfigChangeMeta) => void;
  /** 被静默聚合的消息总数（>0 时展示紧凑角标） */
  suppressedCount?: number;
  /** 被静默聚合的高危消息数（>0 时角标升级为 danger 语义色提示查阅） */
  suppressedCriticalCount?: number;
  /** 点击静默角标或摘要入口时的回调 */
  onOpenDigest?: () => void;
  /** 可选注入当前时间（ms，用于测试固定时钟；生产省略即使用系统时钟） */
  nowMs?: number;
  /** 倒计时刷新周期（ms，默认 1000；传 0 禁用定时器） */
  tickIntervalMs?: number;
  /** 非受控模式下是否自动持久化到本地存储（默认 true） */
  persist?: boolean;
  /** 可选注入持久化存储实现（便于单测或自定义存储桥） */
  storage?: StorageLike | null;
  /** 一键切换进入专注模式时的默认定时分钟数（默认 60） */
  defaultDurationMinutes?: FocusDurationMinutes;
  /** 语言覆盖；未传时回落 `getRendererLocale()` */
  locale?: FocusFilterPillLocale;
  className?: string;
}

export interface FocusFilterPillTexts {
  readonly regionAria: string;
  readonly cycleAria: (currentLabel: string, nextLabel: string) => string;
  readonly menuAria: string;
  readonly popoverAria: string;
  readonly popoverTitle: string;
  readonly popoverSubtitle: string;
  readonly windowSectionLabel: string;
  readonly durationChip: (minutes: FocusDurationMinutes) => string;
  readonly indefiniteWindow: string;
  readonly countdownTitle: (formatted: string) => string;
  readonly suppressedBadgeAria: (count: number, criticalCount: number) => string;
  readonly openDigestAction: (count: number) => string;
  readonly resetAction: string;
  readonly breakthroughHint: string;
}

export const FOCUS_FILTER_PILL_TEXTS: Readonly<
  Record<FocusFilterPillLocale, FocusFilterPillTexts>
> = {
  zh: {
    regionAria: '审批专注防打扰模式',
    cycleAria: (currentLabel, nextLabel) =>
      `当前为「${currentLabel}」，点击一键切换至「${nextLabel}」`,
    menuAria: '展开专注防打扰与定时窗口设置',
    popoverAria: '专注防打扰设置',
    popoverTitle: '审批专注防打扰',
    popoverSubtitle: '专注编码时过滤低优先级噪音，高危与临期审批绝不漏接',
    windowSectionLabel: '定时专注窗口（到期自动恢复全部提醒）',
    durationChip: (minutes) => `${minutes} 分钟`,
    indefiniteWindow: '手动关闭',
    countdownTitle: (formatted) => `距离自动恢复全部提醒剩余 ${formatted}`,
    suppressedBadgeAria: (count, criticalCount) =>
      criticalCount > 0
        ? `已静默聚合 ${count} 条通知（含 ${criticalCount} 条高危），点击查看摘要`
        : `已静默聚合 ${count} 条通知，点击查看摘要`,
    openDigestAction: (count) => `查看静默聚合（${count}）`,
    resetAction: '恢复全部提醒',
    breakthroughHint: '穿透规则：P0 生产发布 · dangerous 工具 · <10m 临期审批 · 全局 Kill-Switch',
  },
  en: {
    regionAria: 'Approval focus filter mode',
    cycleAria: (currentLabel, nextLabel) =>
      `Currently "${currentLabel}". Click to switch to "${nextLabel}".`,
    menuAria: 'Open focus filter and timed window settings',
    popoverAria: 'Focus filter settings',
    popoverTitle: 'Smart Approval Focus',
    popoverSubtitle: 'Filter routine noise while critical and urgent approvals break through',
    windowSectionLabel: 'Timed focus window (auto-recovers to All Alerts)',
    durationChip: (minutes) => `${minutes}m`,
    indefiniteWindow: 'Until cleared',
    countdownTitle: (formatted) => `Auto-resumes all alerts in ${formatted}`,
    suppressedBadgeAria: (count, criticalCount) =>
      criticalCount > 0
        ? `${count} silently aggregated alerts (${criticalCount} critical). Open digest.`
        : `${count} silently aggregated alerts. Open digest.`,
    openDigestAction: (count) => `View silent digest (${count})`,
    resetAction: 'Resume All Alerts',
    breakthroughHint: 'Breakthrough: P0 prod release · dangerous tool · <10m approval · Global Kill-Switch',
  },
};

const MODE_TONE_MAP: Readonly<Record<FocusFilterMode, StatusTone>> = {
  all: 'neutral',
  critical_only: 'warning',
  silent_digest: 'info',
};

function ModeIcon({
  mode,
  className,
}: {
  mode: FocusFilterMode;
  className?: string;
}): React.JSX.Element {
  if (mode === 'critical_only') {
    return <ShieldAlert className={className} aria-hidden="true" />;
  }
  if (mode === 'silent_digest') {
    return <BellOff className={className} aria-hidden="true" />;
  }
  return <Bell className={className} aria-hidden="true" />;
}

function nextCycleMode(mode: FocusFilterMode): FocusFilterMode {
  if (mode === 'all') return 'critical_only';
  if (mode === 'critical_only') return 'silent_digest';
  return 'all';
}

export function FocusFilterPill({
  config,
  defaultConfig,
  onConfigChange,
  suppressedCount = 0,
  suppressedCriticalCount = 0,
  onOpenDigest,
  nowMs,
  tickIntervalMs = 1000,
  persist = true,
  storage,
  defaultDurationMinutes = DEFAULT_FOCUS_DURATION_MINUTES,
  locale,
  className,
}: FocusFilterPillProps): React.JSX.Element {
  const isControlled = config !== undefined;

  const [clockMs, setClockMs] = useState<number>(() =>
    typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now(),
  );
  const [menuOpen, setMenuOpen] = useState<boolean>(false);

  const [internalConfig, setInternalConfig] = useState<FocusFilterConfig>(() => {
    const initialNow = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
    if (isControlled) {
      return resolveEffectiveFocusConfig(config, initialNow).config;
    }
    if (persist) {
      const loaded = loadFocusFilterConfig(storage, initialNow);
      if (loaded.mode !== 'all' || !defaultConfig) {
        return loaded;
      }
    }
    return resolveEffectiveFocusConfig(defaultConfig, initialNow).config;
  });

  const effectiveNowMs =
    typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : clockMs;

  const rawConfig = isControlled ? config : internalConfig;

  const resolution = useMemo(
    () => resolveEffectiveFocusConfig(rawConfig, effectiveNowMs),
    [rawConfig, effectiveNowMs],
  );

  const effectiveConfig = resolution.config;
  const activeMode = effectiveConfig.mode;
  const countdownText =
    activeMode !== 'all' &&
    resolution.remainingWindowMs !== null &&
    resolution.remainingWindowMs > 0
      ? formatFocusCountdown(resolution.remainingWindowMs)
      : null;

  const safeSuppressedCount =
    Number.isFinite(suppressedCount) && suppressedCount > 0 ? Math.floor(suppressedCount) : 0;
  const safeCriticalSuppressed =
    Number.isFinite(suppressedCriticalCount) && suppressedCriticalCount > 0
      ? Math.min(safeSuppressedCount, Math.floor(suppressedCriticalCount))
      : 0;

  const lastExpiredKeyRef = useRef<string | null>(null);

  const commitConfig = useCallback(
    (next: FocusFilterConfig, source: FocusConfigChangeSource, previousMode: FocusFilterMode) => {
      const clean = normalizeFocusFilterConfig(next, effectiveNowMs);
      if (!isControlled) {
        setInternalConfig(clean);
        if (persist) {
          saveFocusFilterConfig(clean, storage, effectiveNowMs);
        }
      }
      onConfigChange?.(clean, { source, previousMode });
    },
    [effectiveNowMs, isControlled, onConfigChange, persist, storage],
  );

  // 定时窗口到期时自动同步回写并通知上层
  useEffect(() => {
    if (!resolution.expiredRecovered || !resolution.recoveredFromMode) {
      lastExpiredKeyRef.current = null;
      return;
    }
    const expiryKey = `${resolution.recoveredFromMode}:${rawConfig?.expiresAtMs ?? 'none'}`;
    if (lastExpiredKeyRef.current === expiryKey) {
      return;
    }
    lastExpiredKeyRef.current = expiryKey;
    commitConfig(resolution.config, 'timer_expired', resolution.recoveredFromMode);
  }, [
    commitConfig,
    rawConfig?.expiresAtMs,
    resolution.config,
    resolution.expiredRecovered,
    resolution.recoveredFromMode,
  ]);

  // 仅在存在有效定时专注窗口且未注入固定时钟时启动轻量倒计时刷新
  useEffect(() => {
    if (nowMs !== undefined) return undefined;
    if (tickIntervalMs <= 0) return undefined;
    if (effectiveConfig.mode === 'all' || effectiveConfig.expiresAtMs === null) {
      return undefined;
    }

    const timer = setInterval(() => {
      setClockMs(Date.now());
    }, tickIntervalMs);

    return () => {
      clearInterval(timer);
    };
  }, [effectiveConfig.expiresAtMs, effectiveConfig.mode, nowMs, tickIntervalMs]);

  const resolvedLocale: FocusFilterPillLocale = locale ?? getRendererLocale();
  const copy = FOCUS_FILTER_PILL_TEXTS[resolvedLocale];
  const modeCopy = FOCUS_MODE_COPY[resolvedLocale];
  const currentModeCopy = modeCopy[activeMode];
  const nextModeCopy = modeCopy[nextCycleMode(activeMode)];

  const actionNow = (): number => {
    if (typeof nowMs === 'number' && Number.isFinite(nowMs)) return nowMs;
    const liveNow = Date.now();
    setClockMs(liveNow);
    return liveNow;
  };

  const handleCycleClick = (): void => {
    const t = actionNow();
    const next = cycleFocusMode(effectiveConfig, t, defaultDurationMinutes);
    commitConfig(next, 'cycle', activeMode);
  };

  const handleSelectMode = (targetMode: FocusFilterMode): void => {
    const t = actionNow();
    let next: FocusFilterConfig;
    if (targetMode === 'all') {
      next = applyFocusMode(effectiveConfig, 'all', { nowMs: t });
    } else {
      const duration = effectiveConfig.durationMinutes ?? defaultDurationMinutes;
      next = startFocusWindow(effectiveConfig, targetMode, duration, t);
    }
    commitConfig(next, 'select_mode', activeMode);
    setMenuOpen(false);
  };

  const handleSelectDuration = (minutes: FocusDurationMinutes): void => {
    const t = actionNow();
    const targetMode: FocusFilterMode = activeMode === 'all' ? 'critical_only' : activeMode;
    const next = startFocusWindow(effectiveConfig, targetMode, minutes, t);
    commitConfig(next, 'select_duration', activeMode);
  };

  const handleResetToAll = (): void => {
    const t = actionNow();
    const next = applyFocusMode(effectiveConfig, 'all', { nowMs: t });
    commitConfig(next, 'reset', activeMode);
    setMenuOpen(false);
  };

  const containerToneClass =
    activeMode === 'critical_only'
      ? 'border-warning/30 bg-warning-soft text-warning'
      : activeMode === 'silent_digest'
        ? 'border-info/30 bg-info-soft text-info'
        : 'border-border-default bg-elevated text-fg-secondary';

  const badgeTone: StatusTone =
    safeCriticalSuppressed > 0
      ? 'danger'
      : activeMode === 'critical_only'
        ? 'warning'
        : activeMode === 'silent_digest'
          ? 'info'
          : 'neutral';

  const digestCountLabel = formatSuppressedBadgeCount(safeSuppressedCount);

  return (
    <div
      role="group"
      aria-label={copy.regionAria}
      data-testid="focus-filter-pill"
      data-mode={activeMode}
      data-has-timer={countdownText ? 'true' : 'false'}
      data-suppressed-count={String(safeSuppressedCount)}
      className={cn(
        'inline-flex h-7 items-center rounded-full border shadow-xs select-none',
        'transition-colors duration-fast ease-standard motion-reduce:transition-none',
        containerToneClass,
        className,
      )}
    >
      <button
        type="button"
        data-testid="focus-filter-cycle-btn"
        aria-label={copy.cycleAria(currentModeCopy.label, nextModeCopy.label)}
        title={currentModeCopy.description}
        onClick={handleCycleClick}
        className={cn(
          'inline-flex h-full cursor-pointer items-center gap-1.5 rounded-l-full pl-2.5 pr-2 text-xs font-medium',
          'transition-colors duration-fast ease-standard motion-reduce:transition-none',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
          activeMode === 'all' ? 'text-fg-secondary hover:bg-subtle hover:text-fg-primary' : 'hover:opacity-90',
        )}
      >
        <StatusDot
          tone={MODE_TONE_MAP[activeMode]}
          className="h-1.5 w-1.5"
        />
        <ModeIcon mode={activeMode} className="size-3.5 shrink-0" />
        <span data-testid="focus-filter-mode-label">{currentModeCopy.shortLabel}</span>

        {countdownText ? (
          <span
            data-testid="focus-filter-countdown"
            title={copy.countdownTitle(countdownText)}
            className="inline-flex items-center gap-0.5 rounded-full bg-surface/70 px-1.5 py-0.5 font-mono text-[11px] leading-none text-fg-primary tabular-nums"
          >
            <Clock className="size-2.5 shrink-0 text-fg-muted" aria-hidden="true" />
            <span>{countdownText}</span>
          </span>
        ) : null}
      </button>

      {safeSuppressedCount > 0 ? (
        onOpenDigest ? (
          <button
            type="button"
            data-testid="focus-filter-digest-badge"
            aria-label={copy.suppressedBadgeAria(safeSuppressedCount, safeCriticalSuppressed)}
            title={copy.suppressedBadgeAria(safeSuppressedCount, safeCriticalSuppressed)}
            onClick={onOpenDigest}
            className={cn(
              'mr-1 inline-flex cursor-pointer items-center rounded-full',
              'transition-colors duration-fast ease-standard motion-reduce:transition-none',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
            )}
          >
            <Badge tone={badgeTone} size="sm" className="px-1.5 py-0 text-[11px] tabular-nums">
              <Inbox className="size-2.5 shrink-0" aria-hidden="true" />
              <span>{digestCountLabel}</span>
            </Badge>
          </button>
        ) : (
          <span
            data-testid="focus-filter-digest-badge"
            aria-label={copy.suppressedBadgeAria(safeSuppressedCount, safeCriticalSuppressed)}
            title={copy.suppressedBadgeAria(safeSuppressedCount, safeCriticalSuppressed)}
            className="mr-1 inline-flex items-center"
          >
            <Badge tone={badgeTone} size="sm" className="px-1.5 py-0 text-[11px] tabular-nums">
              <Inbox className="size-2.5 shrink-0" aria-hidden="true" />
              <span>{digestCountLabel}</span>
            </Badge>
          </span>
        )
      ) : null}

      <Popover open={menuOpen} onOpenChange={setMenuOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-testid="focus-filter-menu-btn"
            aria-label={copy.menuAria}
            aria-expanded={menuOpen}
            className={cn(
              'inline-flex h-full cursor-pointer items-center justify-center rounded-r-full border-l border-border-subtle px-1.5',
              'transition-colors duration-fast ease-standard motion-reduce:transition-none',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
              activeMode === 'all' ? 'text-fg-muted hover:bg-subtle hover:text-fg-primary' : 'hover:opacity-90',
            )}
          >
            <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
          </button>
        </PopoverTrigger>

        <PopoverContent
          align="end"
          sideOffset={6}
          aria-label={copy.popoverAria}
          data-testid="focus-filter-popover"
          className="w-80 space-y-3 p-3"
        >
          <div className="space-y-0.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-fg-primary">{copy.popoverTitle}</span>
              {countdownText ? (
                <Badge tone={MODE_TONE_MAP[activeMode]} size="sm" className="font-mono tabular-nums">
                  <Clock className="size-3 shrink-0" aria-hidden="true" />
                  <span>{countdownText}</span>
                </Badge>
              ) : activeMode !== 'all' ? (
                <Badge tone="neutral" size="sm">
                  {copy.indefiniteWindow}
                </Badge>
              ) : null}
            </div>
            <p className="text-[11px] leading-snug text-fg-muted">{copy.popoverSubtitle}</p>
          </div>

          <div className="space-y-1" role="radiogroup" aria-label={copy.popoverTitle}>
            {FOCUS_FILTER_MODES.map((modeKey) => {
              const selected = activeMode === modeKey;
              const info = modeCopy[modeKey];
              return (
                <button
                  key={modeKey}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`focus-mode-option-${modeKey}`}
                  onClick={() => handleSelectMode(modeKey)}
                  className={cn(
                    'flex w-full cursor-pointer items-start gap-2 rounded-control border px-2.5 py-2 text-left',
                    'transition-colors duration-fast ease-standard motion-reduce:transition-none',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
                    selected
                      ? 'border-border-strong bg-subtle text-fg-primary'
                      : 'border-transparent bg-transparent text-fg-secondary hover:bg-subtle/70 hover:text-fg-primary',
                  )}
                >
                  <ModeIcon
                    mode={modeKey}
                    className={cn(
                      'mt-0.5 size-3.5 shrink-0',
                      modeKey === 'critical_only'
                        ? 'text-warning'
                        : modeKey === 'silent_digest'
                          ? 'text-info'
                          : 'text-fg-muted',
                    )}
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-fg-primary">{info.label}</span>
                      {selected ? (
                        <Check className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
                      ) : null}
                    </div>
                    <p className="text-[11px] leading-snug text-fg-muted">{info.description}</p>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="space-y-1.5 border-t border-border-subtle pt-2.5">
            <div className="text-[11px] font-medium text-fg-muted">{copy.windowSectionLabel}</div>
            <div className="grid grid-cols-3 gap-1.5">
              {FOCUS_DURATION_PRESETS.map((minutes) => {
                const isSelectedDuration =
                  activeMode !== 'all' &&
                  effectiveConfig.durationMinutes === minutes &&
                  countdownText !== null;
                return (
                  <button
                    key={minutes}
                    type="button"
                    data-testid={`focus-duration-${minutes}`}
                    aria-pressed={isSelectedDuration}
                    onClick={() => handleSelectDuration(minutes)}
                    className={cn(
                      'inline-flex h-7 min-h-[var(--control-h-sm)] cursor-pointer items-center justify-center rounded-sm border px-2 text-xs font-medium tabular-nums',
                      'transition-colors duration-fast ease-standard motion-reduce:transition-none',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
                      isSelectedDuration
                        ? 'border-accent bg-accent text-accent-fg'
                        : 'border-border-default bg-surface text-fg-secondary hover:bg-subtle hover:text-fg-primary',
                    )}
                  >
                    {copy.durationChip(minutes)}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] leading-snug text-fg-subtle">{copy.breakthroughHint}</p>
          </div>

          {activeMode !== 'all' || (safeSuppressedCount > 0 && onOpenDigest) ? (
            <div className="flex items-center justify-between gap-2 border-t border-border-subtle pt-2.5">
              {safeSuppressedCount > 0 && onOpenDigest ? (
                <Button
                  type="button"
                  variant="subtle"
                  size="xs"
                  data-testid="focus-filter-open-digest-btn"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenDigest();
                  }}
                >
                  <Inbox className="size-3" aria-hidden="true" />
                  <span>{copy.openDigestAction(safeSuppressedCount)}</span>
                </Button>
              ) : (
                <span />
              )}

              {activeMode !== 'all' ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-testid="focus-filter-reset-btn"
                  onClick={handleResetToAll}
                >
                  <RotateCcw className="size-3" aria-hidden="true" />
                  <span>{copy.resetAction}</span>
                </Button>
              ) : null}
            </div>
          ) : null}
        </PopoverContent>
      </Popover>
    </div>
  );
}

export default FocusFilterPill;
