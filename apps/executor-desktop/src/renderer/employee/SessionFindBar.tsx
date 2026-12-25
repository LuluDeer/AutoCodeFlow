/**
 * C4（Wave 30）会话内查找条 —— 受控展示组件（不取数、不持有会话状态）。
 *
 * 交互口径（与同壳 `local-agent/components/TerminalSessionSearchBar.tsx` 对齐，但
 * **刻意不 import** 那边：终端搜索是「行文本搜索 + mark 切片」，员工会话是「步骤行 /
 * 工具调用命中 + 窗口化定位」，共享的只有键盘约定）：
 *
 *   - `Ctrl/Cmd+F` 打开、再次按回到输入框并全选（快捷键在 `SessionPane` 里注册，
 *     因为只有它知道「会话是否打开」；本组件只负责输入框内的键）；
 *   - `Enter` 下一个、`Shift+Enter` 上一个（环绕由调用方走纯函数 `nextHit`/`prevHit`）；
 *   - `Esc` 关闭。
 *
 * **诚实提示**：条上常驻「仅搜索已加载内容（N 步）」（`result.loadedSteps` 只统计已加载
 * 且会被渲染的步骤）——长会话未加载的部分不在本地，假装能搜全量是假的。命中达到上限
 * 时另起一行说明「只列出前 N 条」（不是「搜完了」）。
 */
import React from 'react';
import type { RefObject } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { Badge, IconButton, Input } from '../ui';
import type { SessionFindResult } from './session-find';
import { tSessionFind } from './session-find-texts';

export interface SessionFindBarProps {
  query: string;
  result: SessionFindResult;
  /** 已钳好的当前命中索引（`-1` = 无命中）。 */
  current: number;
  /** 输入框 ref（SessionPane 用它 `focus()/select()`）。 */
  inputRef?: RefObject<HTMLInputElement | null>;
  onQueryChange(value: string): void;
  /** 上一条(-1) / 下一条(+1)；环绕由调用方走纯函数。 */
  onStep(direction: 1 | -1): void;
  onClose(): void;
}

export function SessionFindBar({
  query,
  result,
  current,
  inputRef,
  onQueryChange,
  onStep,
  onClose,
}: SessionFindBarProps): React.JSX.Element {
  const total = result.hits.length;
  const position = total === 0 ? 0 : Math.min(Math.max(current, 0), total - 1) + 1;
  const hasMatches = total > 0;
  const noMatches = query.trim().length > 0 && total === 0;

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    // IME 组合态一律放行给输入法（中文输入的 Enter 是上屏，不是「下一个」）。
    if (event.nativeEvent?.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      if (hasMatches) onStep(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  return (
    <div
      data-testid="employee-session-find-bar"
      className="shrink-0 space-y-0.5 border-b border-border-subtle/80 bg-panel px-4 py-1"
    >
      <div className="flex items-center gap-1">
        <Search className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
        <Input
          ref={inputRef}
          data-testid="employee-session-find-input"
          inputSize="sm"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={tSessionFind('employee.find.placeholder')}
          aria-label={tSessionFind('employee.find.inputLabel')}
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 text-ui-xs"
        />
        {noMatches ? (
          <span
            data-testid="employee-session-find-empty"
            className="shrink-0 text-ui-xs text-fg-muted"
          >
            {tSessionFind('employee.find.noMatch')}
          </span>
        ) : null}
        <Badge
          data-testid="employee-session-find-count"
          aria-live="polite"
          aria-label={tSessionFind('employee.find.countAria', position, total)}
          tone={hasMatches ? 'info' : 'neutral'}
        >
          {tSessionFind('employee.find.count', position, total)}
        </Badge>
        <IconButton
          type="button"
          variant="ghost"
          size="sm"
          className="size-6"
          label={tSessionFind('employee.find.prev')}
          title={tSessionFind('employee.find.prev')}
          disabled={!hasMatches}
          data-testid="employee-session-find-prev"
          onClick={() => onStep(-1)}
        >
          <ChevronUp className="size-3.5" />
        </IconButton>
        <IconButton
          type="button"
          variant="ghost"
          size="sm"
          className="size-6"
          label={tSessionFind('employee.find.next')}
          title={tSessionFind('employee.find.next')}
          disabled={!hasMatches}
          data-testid="employee-session-find-next"
          onClick={() => onStep(1)}
        >
          <ChevronDown className="size-3.5" />
        </IconButton>
        <IconButton
          type="button"
          variant="ghost"
          size="sm"
          className="size-6"
          label={tSessionFind('employee.find.close')}
          title={tSessionFind('employee.find.close')}
          data-testid="employee-session-find-close"
          onClick={onClose}
        >
          <X className="size-3.5" />
        </IconButton>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 text-ui-xs text-fg-subtle">
        <span
          data-testid="employee-session-find-scope"
          className="min-w-0 truncate"
          title={tSessionFind('employee.find.hint')}
        >
          {tSessionFind('employee.find.loadedOnly', result.loadedSteps)}
        </span>
        {result.truncated ? (
          <span data-testid="employee-session-find-truncated">
            {tSessionFind('employee.find.truncated', result.hits.length)}
          </span>
        ) : null}
      </div>
    </div>
  );
}
