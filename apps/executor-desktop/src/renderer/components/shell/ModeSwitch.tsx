/**
 * 左侧品牌区的双模式分段控件（工作台 / 执行器）。
 *
 * 纯受控：父级持有 mode 并响应 onSelect。展开态是整宽轨道 + 滑动指示器，
 * 切换有明确的位置反馈；折叠后的图标轨只容得下一个按钮，因此紧凑态改为
 * 「目标模式图标」单按钮，点击直接切换，不再把双段轨道硬压进 56px 侧栏。
 * 动效 160ms 缓出，prefers-reduced-motion 下自动关闭。
 */
import React, { useRef } from 'react';
import { Activity, Sparkles } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger, cn } from '../../ui';
import { lt, type LtKey } from '../../local-agent/texts';
import type { WorkbenchAttentionBadge } from '../../local-agent/useWorkbenchAttention';

export type AppMode = 'workbench' | 'executor';

export interface ModeSwitchProps {
  mode: AppMode;
  onSelect(next: AppMode): void;
  compact?: boolean;
  /**
   * R35 D1：待审批 / 失败会话的跨 Tab 提醒。只挂在「工作台」入口上（执行器侧栏
   * 顶部），工作台内由 R34 的 wb-pending-approvals 铃铛负责，不在这里重复。
   * 点击仍走 onSelect('workbench') → App.selectTab 的首个待处理会话直达 + markSeen。
   */
  workbenchBadge?: WorkbenchAttentionBadge;
}

const MODES: readonly AppMode[] = ['workbench', 'executor'];

const LABEL_KEY: Record<AppMode, LtKey> = {
  workbench: 'modeSwitch.workbench',
  executor: 'modeSwitch.executor',
};

const SWITCH_LABEL_KEY: Record<AppMode, LtKey> = {
  workbench: 'modeSwitch.switchToWorkbench',
  executor: 'modeSwitch.switchToExecutor',
};

export default function ModeSwitch({
  mode,
  onSelect,
  compact = false,
  workbenchBadge,
}: ModeSwitchProps): React.JSX.Element {
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const activeIndex = MODES.indexOf(mode);
  const nextMode = MODES[(MODES.length + activeIndex + 1) % MODES.length];
  // 角标口径与 R33/R34 的 useWorkbenchAttention 一致：count=未读待审批+失败会话数，
  // failed=其中含失败（旧 NavButton 的 bg-danger / bg-warning 同款语义）。
  const badgeCount = workbenchBadge && workbenchBadge.count > 0 ? workbenchBadge.count : 0;
  const badgeText = badgeCount > 99 ? '99+' : String(badgeCount);
  const badgeTone = workbenchBadge?.failed === true
    ? 'bg-danger text-on-danger'
    : 'bg-warning text-on-warning';

  if (compact) {
    const NextIcon = nextMode === 'workbench' ? Sparkles : Activity;
    const nextLabel = lt(SWITCH_LABEL_KEY[nextMode]);
    const showBadge = nextMode === 'workbench' && badgeCount > 0;
    const nextAria = showBadge
      ? lt('modeSwitch.workbenchPendingAria', nextLabel, badgeCount)
      : nextLabel;
    return (
      <div
        role="group"
        aria-label={lt('modeSwitch.label')}
        data-testid="mode-switch"
        data-compact="true"
        className="flex h-9 w-full items-center justify-center"
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={nextAria}
              title={nextAria}
              data-testid={`mode-switch-${nextMode}`}
              onClick={() => onSelect(nextMode)}
              className="app-no-drag relative inline-flex size-8 items-center justify-center rounded-lg text-fg-secondary transition-colors duration-200 hover:bg-menu-hover hover:text-fg-primary cursor-pointer select-none"
            >
              <NextIcon className="size-4 shrink-0" aria-hidden="true" />
              {showBadge ? (
                <span
                  data-testid="mode-switch-workbench-badge"
                  aria-hidden="true"
                  className={cn(
                    'absolute -top-1 -right-1 inline-flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-1 text-ui-xs font-semibold leading-none tabular-nums',
                    badgeTone,
                  )}
                >
                  {badgeText}
                </span>
              ) : null}
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">{nextLabel}</TooltipContent>
        </Tooltip>
      </div>
    );
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const next = MODES[(activeIndex + MODES.length + delta) % MODES.length];
    onSelect(next);
    buttons.current[MODES.indexOf(next)]?.focus();
  }

  return (
    <div
      role="group"
      aria-label={lt('modeSwitch.label')}
      data-testid="mode-switch"
      onKeyDown={handleKeyDown}
      className="relative grid h-9 w-full max-w-full grid-cols-2 items-center rounded-lg border border-border-subtle bg-card/60 p-1"
    >
      {/* 滑动指示器：宽度 = 轨道半格，translate-x-full 精确落到第二格 */}
      <span
        aria-hidden="true"
        data-testid="mode-switch-indicator"
        data-active={mode}
        className={cn(
          'pointer-events-none absolute inset-y-1 left-1 w-[calc(50%-0.5rem)] rounded-md border border-border-subtle bg-card-selected shadow-sm',
          'transition-transform duration-base ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
          activeIndex === 1 && 'translate-x-full',
        )}
      />
      {MODES.map((entry, index) => {
        const selected = mode === entry;
        const Icon = entry === 'workbench' ? Sparkles : Activity;
        const label = lt(LABEL_KEY[entry]);
        const showBadge = entry === 'workbench' && badgeCount > 0;
        const ariaLabel = showBadge
          ? lt('modeSwitch.workbenchPendingAria', label, badgeCount)
          : label;
        return (
          <button
            key={entry}
            ref={(node) => { buttons.current[index] = node; }}
            type="button"
            aria-pressed={selected}
            aria-label={ariaLabel}
            title={ariaLabel}
            data-testid={`mode-switch-${entry}`}
            onClick={() => onSelect(entry)}
            className={cn(
              'relative z-10 inline-flex h-7 min-w-0 items-center justify-center gap-1.5 rounded-md px-1.5 text-ui-xs leading-none transition-colors duration-200 cursor-pointer select-none',
              selected ? 'font-medium text-fg-primary' : 'text-fg-muted hover:text-fg-primary',
            )}
          >
            <Icon
              className={cn(
                'size-3.5 shrink-0 transition-transform duration-base ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                selected ? 'scale-110' : 'scale-100 opacity-80',
              )}
              aria-hidden="true"
            />
            <span className="truncate">{label}</span>
            {showBadge ? (
              <span
                data-testid="mode-switch-workbench-badge"
                aria-hidden="true"
                className={cn(
                  'inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1.5 text-ui-xs font-semibold leading-none tabular-nums',
                  badgeTone,
                )}
              >
                {badgeText}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
