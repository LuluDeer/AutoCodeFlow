/**
 * 对话问题导航：对话滚动区左侧的 turn 刻度条（纯展示组件）。
 *
 * 刻度条借鉴本地参考库的结构：每轮一条横线，当前/悬停项放大，悬停或聚焦时
 * 显示用户问题与助手预览的浮层。数据由 turnNavItemsOf(turnGroups) 派生，
 * 不直接读取会话状态，便于纯函数自检。
 */
import React, { useRef, useState } from 'react';
import { cn } from '../../ui';
import { lt } from '../texts';
import type { ConversationTurnGroup } from '../conversation/turn-units';

export interface TurnNavItem {
  /** 0-based，与 data-turn-index 一致。 */
  index: number;
  key: string;
  userText: string;
  assistantText: string;
  isRunning: boolean;
}

export interface ConversationTurnNavigatorProps {
  items: readonly TurnNavItem[];
  activeIndex: number;
  onJump: (index: number) => void;
}

/** 浮层预览只做可读摘要；完整原文留在消息正文。 */
const TURN_NAV_PREVIEW_CHARS = 240;

function clipPreview(text: string): string {
  if (text.length <= TURN_NAV_PREVIEW_CHARS) return text;
  return `${text.slice(0, TURN_NAV_PREVIEW_CHARS - 1).trimEnd()}…`;
}

function cleanSummary(raw: unknown): string {
  return typeof raw === 'string' ? clipPreview(raw.trim()) : '';
}

export interface TurnNavItemsOptions {
  running?: boolean;
}

/**
 * 从当前 turnGroups 生成导航项（纯函数，不改输入）：
 * - userText：组内第一条 user message 的 summary；空则「用户输入」兜底。
 * - assistantText：组内第一条非空 assistant message 的 summary；无正文时，
 *   最后一组且会话 running 显示「助手仍在工作」，其余显示「暂无助手正文」。
 * - isRunning：仅最后一组且会话 running 时为 true。
 */
export function turnNavItemsOf(
  groups: readonly ConversationTurnGroup[],
  runningOrOptions: boolean | TurnNavItemsOptions = false,
): TurnNavItem[] {
  const list = Array.isArray(groups) ? groups : [];
  const running = typeof runningOrOptions === 'boolean'
    ? runningOrOptions
    : Boolean(runningOrOptions?.running);
  const lastPosition = list.length - 1;
  return list.map((group, position) => {
    const units = Array.isArray(group.units) ? group.units : [];
    let userText = '';
    let userSeen = false;
    let assistantText = '';
    for (const unit of units) {
      if (unit.kind !== 'message') continue;
      const step = unit.step;
      if (!step) continue;
      if (!userSeen && step.kind === 'user') {
        userSeen = true;
        userText = cleanSummary(step.summary);
      } else if (!assistantText && step.kind === 'assistant') {
        assistantText = cleanSummary(step.summary);
      }
    }
    const isLast = position === lastPosition;
    const isRunning = isLast && running;
    return {
      index: typeof group.index === 'number' ? group.index : position,
      key: typeof group.key === 'string' && group.key !== '' ? group.key : `turn-${position}`,
      userText: userText || lt('localWb4.turnNav.userFallback'),
      assistantText: assistantText
        || (isRunning ? lt('localWb4.turnNav.runningAssistant') : lt('localWb4.turnNav.emptyAssistant')),
      isRunning,
    };
  });
}

/**
 * 纯展示：>=2 项才显示；窄窗口隐藏（lg 以下），主区 1440 可见。
 * hover/focus 的浮层用 state 控制（不做延迟），键盘 focus 同样可见。
 */
export function ConversationTurnNavigator({
  items,
  activeIndex,
  onJump,
}: ConversationTurnNavigatorProps): React.JSX.Element | null {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const [previewTop, setPreviewTop] = useState(0);
  const navRef = useRef<HTMLElement | null>(null);
  const previewIndex = hoverIndex ?? focusIndex;
  const previewItem = previewIndex === null ? undefined : items[previewIndex];

  function anchorPreview(element: HTMLElement | null): void {
    const nav = navRef.current;
    if (!nav || !element || typeof element.getBoundingClientRect !== 'function') return;
    const rect = element.getBoundingClientRect();
    const navRect = nav.getBoundingClientRect();
    setPreviewTop(rect.top - navRect.top + rect.height / 2);
  }

  if (items.length < 2) return null;

  return (
    <nav
      ref={navRef}
      aria-label={lt('localWb4.turnNav.label')}
      data-testid="wb-turn-navigator"
      className="absolute inset-y-0 left-3 z-10 w-6 hidden lg:flex flex-col items-center justify-center pointer-events-none"
    >
      <div
        className="pointer-events-auto flex max-h-[calc(100%-2rem)] w-6 flex-col items-center gap-0.5 overflow-x-hidden overflow-y-auto py-1"
        onScroll={() => {
          setHoverIndex(null);
          setFocusIndex(null);
        }}
      >
        {items.map((item, position) => {
          const active = item.index === activeIndex;
          const open = previewIndex === position;
          const tooltipId = `wb-turn-nav-tooltip-${item.index}`;
          return (
            <div key={item.key} className="relative flex w-6 shrink-0 items-center">
              <button
                type="button"
                data-testid={`wb-turn-nav-item-${item.index}`}
                data-item-index={position}
                data-active={active ? 'true' : 'false'}
                data-running={item.isRunning ? 'true' : 'false'}
                aria-label={lt('localWb4.turnNav.jumpTo', item.index + 1)}
                aria-current={active ? 'location' : undefined}
                aria-posinset={position + 1}
                aria-setsize={items.length}
                aria-describedby={open ? tooltipId : undefined}
                className="group flex h-2.5 w-6 cursor-pointer items-center justify-start rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                onClick={() => onJump(item.index)}
                onMouseEnter={(event) => {
                  setHoverIndex(position);
                  anchorPreview(event.currentTarget);
                }}
                onMouseLeave={() => setHoverIndex(null)}
                onFocus={(event) => {
                  setFocusIndex(position);
                  anchorPreview(event.currentTarget);
                }}
                onBlur={() => setFocusIndex(null)}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'block h-0.5 w-2 origin-left rounded-full bg-fg-subtle transition-[width,transform,background-color] duration-150 ease-out motion-reduce:transition-none group-hover:scale-x-150',
                    open && 'scale-x-150',
                    active && 'w-4 bg-fg-primary',
                    item.isRunning && !active && 'bg-accent',
                  )}
                />
              </button>
            </div>
          );
        })}
      </div>
      {previewItem ? (
        <div
          id={`wb-turn-nav-tooltip-${previewItem.index}`}
          role="tooltip"
          data-testid={`wb-turn-nav-tooltip-${previewItem.index}`}
          style={{ top: previewTop }}
          className="pointer-events-none absolute left-7 z-30 w-80 max-w-[calc(100vw-2rem)] -translate-y-1/2 rounded-xl border border-border-default bg-popover p-3 text-fg-primary shadow-lg"
        >
          <p className="line-clamp-2 whitespace-pre-line text-ui-base font-medium leading-5">
            {previewItem.userText}
          </p>
          <p
            className={cn(
              'mt-1.5 line-clamp-3 whitespace-pre-line text-ui-base leading-5',
              previewItem.isRunning ? 'text-fg-muted' : 'text-fg-secondary',
            )}
          >
            {previewItem.assistantText}
          </p>
        </div>
      ) : null}
    </nav>
  );
}

export default ConversationTurnNavigator;
