/**
 * C8：员工会话 composer 的 `@` 引用浮层（**受控展示组件**）。
 *
 * 纪律：
 *  - 不自己取数（候选由 SessionComposer 用 `employee-mention.ts` 算好后传入），
 *    本文件无 api / IPC / localStorage；
 *  - 不 import `renderer/local-agent`（两条产品线不互相依赖），交互范式对齐即可；
 *  - 只做展示与回调转发：键盘裁决在纯函数 `employeeMentionKey`，插入在
 *    `insertMentionRow`，本组件不写草稿、不发送。
 */
import React from 'react';
import { AtSign, FileText, ListOrdered, X } from 'lucide-react';
import { cn } from '../ui';
import { formatArtifactSize } from './model';
import {
  flattenEmployeeMentionGroups,
  normalizeMentionQuery,
  type EmployeeMentionGroups,
  type EmployeeMentionRow,
} from './employee-mention';
import { tMention } from './employee-mention-texts';

export interface EmployeeMentionPopoverProps {
  open: boolean;
  /** `@` 之后的过滤词（不含 `@`）。 */
  query: string;
  groups: EmployeeMentionGroups;
  /** 扁平行序里的高亮行（产物在前、步骤在后）。 */
  activeIndex: number;
  onHoverIndex: (index: number) => void;
  onSelect: (row: EmployeeMentionRow) => void;
  onClose: () => void;
}

function rowSecondaryText(row: EmployeeMentionRow): string | null {
  if (row.kind === 'artifact') {
    const size = formatArtifactSize(row.sizeBytes ?? 0);
    return row.contentType ? `${size} · ${row.contentType}` : size;
  }
  return row.summary || null;
}

function rowPrimaryText(row: EmployeeMentionRow): string {
  if (row.kind === 'artifact') return row.name ?? '';
  return tMention('mention.step.label', row.seq ?? 0);
}

/**
 * 无候选时不渲染任何空浮层（`open` 且 `total === 0` 也返回 null —— 入口条件
 * 已在 composer 里收口，这里是第二道保险）。
 */
export function EmployeeMentionPopover({
  open,
  query,
  groups,
  activeIndex,
  onHoverIndex,
  onSelect,
  onClose,
}: EmployeeMentionPopoverProps): React.JSX.Element | null {
  if (!open || groups.total <= 0) return null;

  const rows = flattenEmployeeMentionGroups(groups);
  const active = Math.max(0, Math.min(activeIndex, rows.length - 1));
  const hasQuery = normalizeMentionQuery(query).length > 0;

  const renderRow = (row: EmployeeMentionRow, index: number): React.JSX.Element => {
    const isActive = index === active;
    const secondary = rowSecondaryText(row);
    return (
      <button
        key={row.key}
        type="button"
        role="option"
        aria-selected={isActive}
        data-testid="employee-mention-item"
        data-kind={row.kind}
        data-token={row.token}
        title={row.token}
        className={cn(
          'flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left transition-colors duration-fast cursor-pointer',
          isActive
            ? 'bg-menu-hover text-fg-primary'
            : 'text-fg-secondary hover:bg-menu-hover hover:text-fg-primary',
        )}
        // 保持焦点在 textarea：mouseDown 阻止默认，插入后光标才落得回输入框。
        onMouseDown={(event) => event.preventDefault()}
        onMouseEnter={() => onHoverIndex(index)}
        onClick={() => onSelect(row)}
      >
        {row.kind === 'artifact'
          ? <FileText className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
          : <ListOrdered className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-ui-xs font-medium text-fg-primary">{rowPrimaryText(row)}</span>
          {secondary ? (
            <span className="truncate text-ui-xs text-fg-muted">{secondary}</span>
          ) : null}
        </span>
      </button>
    );
  };

  let cursor = 0;
  const section = (
    key: 'artifact' | 'step',
    sectionRows: EmployeeMentionRow[],
    emptyText: string | null,
  ): React.JSX.Element | null => {
    const start = cursor;
    cursor += sectionRows.length;
    // 空组不渲染空标题（过滤把某组滤空时不留下一个光秃秃的分组头）。
    if (sectionRows.length === 0 && !emptyText) return null;
    return (
      <div key={key} data-testid={`employee-mention-group-${key}`}>
        <div className="px-2 pb-0.5 pt-1 text-ui-xs font-medium text-fg-subtle">
          {tMention(key === 'artifact' ? 'mention.group.artifact' : 'mention.group.step')}
        </div>
        {sectionRows.length > 0 ? sectionRows.map((row, idx) => renderRow(row, start + idx)) : (
          emptyText
            ? (
              <p
                data-testid={`employee-mention-group-${key}-empty`}
                className="px-2 py-1.5 text-ui-xs text-fg-muted"
              >
                {emptyText}
              </p>
            )
            : null
        )}
      </div>
    );
  };

  // 产物组：加载失败/未加载 → 「暂无可引用产物」；确实加载到空 → 「本会话还没有产物」。
  // 有过滤词时只保留「加载失败」这一条（否则会把「本次没搜到」说成「没有产物」）。
  const artifactEmptyText = groups.artifactsUnavailable
    ? tMention('mention.artifact.unavailable')
    : hasQuery
      ? null
      : tMention('mention.artifact.empty');
  // 步骤组：只在没有过滤词时说明「还没有可引用的步骤」。
  const stepEmptyText = hasQuery ? null : tMention('mention.step.empty');

  return (
    <div
      data-testid="employee-mention-popover"
      role="listbox"
      aria-label={tMention('mention.title')}
      className="absolute bottom-full left-0 z-40 mb-1 w-96 max-w-[min(420px,calc(100vw-3rem))] rounded-card border border-border-default bg-popover p-1.5 shadow-[var(--shadow-lg)]"
    >
      <div className="mb-1 flex items-center justify-between gap-2 border-b border-border-subtle px-2 pb-1.5 pt-0.5">
        <div className="flex min-w-0 items-center gap-1.5 text-ui-xs font-medium text-fg-muted">
          <AtSign className="size-3 shrink-0 text-fg-subtle" aria-hidden="true" />
          <span className="truncate">{tMention('mention.title')}</span>
        </div>
        <button
          type="button"
          data-testid="employee-mention-close"
          aria-label={tMention('mention.close')}
          title={tMention('mention.hintClose')}
          className="inline-flex size-5 shrink-0 items-center justify-center rounded-control text-fg-subtle transition-colors duration-fast hover:bg-menu-hover hover:text-fg-primary cursor-pointer"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClose}
        >
          <X className="size-3" aria-hidden="true" />
        </button>
      </div>

      <div className="max-h-60 space-y-0.5 overflow-y-auto">
        {section('artifact', groups.artifacts, artifactEmptyText)}
        {section('step', groups.steps, stepEmptyText)}
      </div>

      <div className="mt-1 flex items-center justify-between border-t border-border-subtle px-2 pt-1 text-ui-xs text-fg-subtle">
        <span>{tMention('mention.hintNav')}</span>
        <span>{tMention('mention.hintClose')}</span>
      </div>
    </div>
  );
}

export default EmployeeMentionPopover;
