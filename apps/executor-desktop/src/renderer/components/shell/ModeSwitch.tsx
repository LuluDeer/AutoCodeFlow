/**
 * 左侧品牌区的三模式分段控件（工作台 / 数字员工 / 执行器，ADR-054）。
 *
 * 纯受控：父级持有 mode 并响应 onSelect。展开态是展开式胶囊：未选中只
 * 显示图标圆钮（tooltip 给全名），选中展开为图标+文字——英文长标签
 * （Workbench / Employees / Executor）任一时刻只占一个标签的宽度，不挤
 * 256px 侧栏；折叠后的图标轨只容得下一个按钮，因此紧凑态改为
 * 「下一模式图标」单按钮，按 工作台 → 数字员工 → 执行器 顺序循环切换，
 * 不再把三段轨道硬压进 56px 侧栏。
 * 动效 160ms 缓出，prefers-reduced-motion 下自动关闭。
 */
import React, { useRef } from 'react';
import { Activity, Sparkles, Users } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger, cn } from '../../ui';
import { lt, type LtKey } from '../../local-agent/texts';
import type { WorkbenchAttentionBadge } from '../../local-agent/useWorkbenchAttention';

export type AppMode = 'workbench' | 'employee' | 'executor';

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
  /**
   * 数字员工待办数角标（C1）：挂在「数字员工」入口上，由父级从共享的
   * useEmployeeAttentionBadge() 读 IPC 推送传入。
   * null = 未知（读不到 / 未登录 / 缓存未水合）⇒ 不渲染——**绝不显示 0**；
   * 未传 / 0 同样不渲染（0 是「确实是零」，与「未知」同被隐藏）。
   */
  employeeBadge?: number | null;
}

const MODES: readonly AppMode[] = ['workbench', 'employee', 'executor'];

/** Find the new visible switch; compact mode exposes only its cycle action. */
export function focusModeSwitch(mode: AppMode): boolean {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return false;
  const usable = (button: HTMLButtonElement): boolean => (
    button.getClientRects().length > 0 && !button.closest('[inert], [hidden]')
  );
  const find = (selector: string) => Array.from(document.querySelectorAll<HTMLButtonElement>(selector)).find(usable);
  const target = find(`[data-testid="mode-switch-${mode}"][aria-pressed="true"]`)
    ?? find('[data-testid="mode-switch"][data-compact="true"] button')
    ?? (mode === 'workbench' ? find('[data-testid="wb-sidebar-toggle"]') : undefined);
  target?.focus();
  return target !== undefined;
}

const LABEL_KEY: Record<AppMode, LtKey> = {
  workbench: 'modeSwitch.workbench',
  employee: 'modeSwitch.employee',
  executor: 'modeSwitch.executor',
};

const SWITCH_LABEL_KEY: Record<AppMode, LtKey> = {
  workbench: 'modeSwitch.switchToWorkbench',
  employee: 'modeSwitch.switchToEmployee',
  executor: 'modeSwitch.switchToExecutor',
};

const MODE_ICON: Record<AppMode, typeof Sparkles> = {
  workbench: Sparkles,
  employee: Users,
  executor: Activity,
};

export default function ModeSwitch({
  mode,
  onSelect,
  compact = false,
  workbenchBadge,
  employeeBadge,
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
  const employeeBadgeCount = employeeBadge && employeeBadge > 0 ? employeeBadge : 0;
  const employeeBadgeText = employeeBadgeCount > 99 ? '99+' : String(employeeBadgeCount);

  function selectMode(next: AppMode, fromKeyboard: boolean): void {
    onSelect(next);
    if (!fromKeyboard || next === mode || typeof requestAnimationFrame !== 'function') return;
    requestAnimationFrame(() => {
      if (focusModeSwitch(next)) return;
      if (typeof document !== 'undefined') {
        document.getElementById?.(next === 'executor' ? 'status-tab' : `${next}-panel`)?.focus();
      }
    });
  }

  if (compact) {
    const NextIcon = MODE_ICON[nextMode];
    const nextLabel = lt(SWITCH_LABEL_KEY[nextMode]);
    const showBadge = nextMode === 'workbench' && badgeCount > 0;
    const showEmployeeBadge = nextMode === 'employee' && employeeBadgeCount > 0;
    const nextAria = showBadge
      ? lt('modeSwitch.workbenchPendingAria', nextLabel, badgeCount)
      : showEmployeeBadge
        ? lt('modeSwitch.employeePendingAria', nextLabel, employeeBadgeCount)
        : nextLabel;
    return (
      <div
        role="group"
        aria-label={lt('modeSwitch.label')}
        data-testid="mode-switch"
        data-compact="true"
        className="flex h-11 w-full items-center justify-center"
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={nextAria}
              title={nextAria}
              data-testid={`mode-switch-${nextMode}`}
              onClick={(event) => selectMode(nextMode, event?.detail === 0)}
              className="app-no-drag relative inline-flex size-10 items-center justify-center rounded-lg bg-card/60 text-fg-secondary transition-colors duration-base hover:bg-menu-hover hover:text-fg-primary cursor-pointer select-none"
            >
              <NextIcon className={cn('size-[16px] shrink-0', (showBadge || showEmployeeBadge) && 'translate-y-1')} aria-hidden="true" />
              {showBadge ? (
                <span
                  data-testid="mode-switch-workbench-badge"
                  aria-hidden="true"
                  className={cn(
                    'absolute -top-1 -right-1 inline-flex h-[14px] min-w-[14px] items-center justify-center rounded-full px-1 text-ui-xs font-semibold leading-none tabular-nums',
                    badgeTone,
                  )}
                >
                  {badgeText}
                </span>
              ) : null}
              {showEmployeeBadge ? (
                <span
                  data-testid="mode-switch-employee-badge"
                  aria-hidden="true"
                  className="absolute -top-1 -right-1 inline-flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-warning px-1 text-ui-xs font-semibold leading-none tabular-nums text-on-warning"
                >
                  {employeeBadgeText}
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
    // Tab 可以先进入未选中的按钮。方向键从当前焦点出发，而非上次选中的模式。
    const focused = buttons.current.findIndex((button) => button === event.target);
    const next = MODES[((focused < 0 ? activeIndex : focused) + MODES.length + delta) % MODES.length];
    selectMode(next, true);
    if (next === mode) buttons.current[activeIndex]?.focus();
  }

  return (
    <div
      role="group"
      aria-label={lt('modeSwitch.label')}
      data-testid="mode-switch"
      onKeyDown={handleKeyDown}
      className="flex h-11 w-full max-w-full items-center gap-1 rounded-lg border border-border-subtle bg-card/60 p-1"
    >
      {MODES.map((entry, index) => {
        const selected = mode === entry;
        const Icon = MODE_ICON[entry];
        const label = lt(LABEL_KEY[entry]);
        const showBadge = entry === 'workbench' && badgeCount > 0;
        const showEmployeeBadge = entry === 'employee' && employeeBadgeCount > 0;
        const ariaLabel = showBadge
          ? lt('modeSwitch.workbenchPendingAria', label, badgeCount)
          : showEmployeeBadge
            ? lt('modeSwitch.employeePendingAria', label, employeeBadgeCount)
            : label;
        const button = (
          <button
            key={entry}
            ref={(node) => { buttons.current[index] = node; }}
            type="button"
            aria-pressed={selected}
            aria-label={ariaLabel}
            title={selected ? undefined : ariaLabel}
            data-testid={`mode-switch-${entry}`}
            data-expanded={selected ? 'true' : 'false'}
            onClick={(event) => selectMode(entry, event?.detail === 0)}
            className={cn(
              'relative inline-flex h-8 items-center justify-center gap-1.5 rounded-md text-ui-caption leading-none cursor-pointer select-none',
              'transition-[flex-grow,background-color,color] duration-base ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
              selected
                ? 'min-w-0 flex-1 border border-border-subtle bg-panel px-1.5 font-semibold text-fg-primary shadow-sm'
                : 'min-w-9 shrink-0 flex-none gap-0 px-1.5 text-fg-secondary hover:bg-menu-hover hover:text-fg-primary',
            )}
          >
            <span className="inline-flex shrink-0 items-center gap-1">
              <Icon
                className={cn(
                  'size-[14px] transition-transform duration-base ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                  selected ? 'scale-110 text-focus-ring' : 'scale-100',
                )}
                aria-hidden="true"
              />
              {showBadge ? (
                <span
                  data-testid="mode-switch-workbench-badge"
                  aria-hidden="true"
                  className={cn(
                    'inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full px-1 text-ui-xs font-semibold leading-none tabular-nums',
                    badgeTone,
                  )}
                >
                  {badgeText}
                </span>
              ) : null}
              {showEmployeeBadge ? (
                <span
                  data-testid="mode-switch-employee-badge"
                  aria-hidden="true"
                  className="inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full bg-warning px-1 text-ui-xs font-semibold leading-none tabular-nums text-on-warning"
                >
                  {employeeBadgeText}
                </span>
              ) : null}
            </span>
            <span
              aria-hidden={!selected}
              className={cn(
                'overflow-hidden whitespace-nowrap transition-[max-width,opacity] duration-base ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                selected ? 'max-w-[10rem] truncate opacity-100' : 'max-w-0 opacity-0',
              )}
            >
              {label}
            </span>
          </button>
        );
        if (selected) return button;
        return (
          <Tooltip key={entry}>
            <TooltipTrigger asChild>{button}</TooltipTrigger>
            <TooltipContent side="bottom">{ariaLabel}</TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}
