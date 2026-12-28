/**
 * Inline sibling branch switcher (`< 2 / 3 >`) for diverging workbench turns
 * (inspired by R8 #1 & R7 #1).
 *
 * Features:
 * - Tabular-num counter (`2 / 3`) to eliminate horizontal jitter while cycling;
 * - Keyboard navigation (`ArrowLeft`, `ArrowRight`, `Home`, `End`);
 * - Hover tooltip preview of adjacent sibling label, status, step count,
 *   updated timestamp (`formatDateTime`), and snippet;
 * - Clickable counter popover to jump directly to any sibling branch;
 * - Full light/dark `--cx-*` / `--acf-*` design tokens and `prefers-reduced-motion` support.
 */
import {
  memo,
  useCallback,
  useMemo,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Popover, Tooltip } from 'antd';
import {
  BranchesOutlined,
  CheckOutlined,
  LeftOutlined,
  LoadingOutlined,
  RightOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import { formatDateTime } from '../../utils/timeFormat';
import { sessionStatusLabel } from './statusLabel';

export interface TurnBranchSibling {
  /** Branch or sibling session/turn identifier. */
  id: string;
  /** Optional human-friendly branch label. */
  label?: string | null;
  /** Session or branch status (`completed`, `running`, `failed`, `waiting_approval`, etc.). */
  status?: string | null;
  /** Optional concise reply or prompt preview snippet. */
  preview?: string | null;
  /** Optional branch origin kind (`root`, `fork`, `rewind`). */
  branchKind?: 'root' | 'fork' | 'rewind' | string | null;
  /** Optional step count on this branch. */
  stepCount?: number | null;
  /** Optional ISO timestamp or epoch of last update. */
  updatedAt?: string | number | Date | null;
}

export interface TurnBranchPickerProps {
  /** Ordered sibling branches diverging at this turn. Returns null when <= 1. */
  siblings: readonly TurnBranchSibling[];
  /** Currently active sibling branch id. */
  activeId: string;
  /** Invoked when operator selects a different sibling branch. */
  onSelect: (siblingId: string, sibling: TurnBranchSibling) => void;
  /** Optional step sequence number of the diverging turn. */
  stepSeq?: number;
  /** Disable navigation while branch switch is unavailable. */
  disabled?: boolean;
  /** Show inline loading spinner while branch switch is in flight. */
  loading?: boolean;
  /** Wrap around at ends instead of disabling prev/next boundary buttons. */
  wrap?: boolean;
  /** Compact density for inline turn header/footer bars (default true). */
  compact?: boolean;
  /** Optional extra className. */
  className?: string;
}

interface BranchPickerCopy {
  groupAria: (current: number, total: number) => string;
  prevAria: string;
  nextAria: string;
  counterAria: (current: number, total: number) => string;
  prevHint: string;
  nextHint: string;
  keyboardHint: string;
  popoverTitle: (total: number) => string;
  untitledBranch: (index: number) => string;
  stepCount: (count: number) => string;
  currentBadge: string;
  kindRoot: string;
  kindFork: string;
  kindRewind: string;
}

const EN_COPY: BranchPickerCopy = {
  groupAria: (cur, total) => `Branch switcher (${cur} of ${total})`,
  prevAria: 'Previous branch',
  nextAria: 'Next branch',
  counterAria: (cur, total) => `Branch ${cur} of ${total}, open branch list`,
  prevHint: 'Previous branch',
  nextHint: 'Next branch',
  keyboardHint: 'Use Left/Right arrows to switch branches',
  popoverTitle: (total) => `Branches at this turn (${total})`,
  untitledBranch: (index) => `Branch ${index}`,
  stepCount: (count) => `${count} steps`,
  currentBadge: 'Current',
  kindRoot: 'Main',
  kindFork: 'Fork',
  kindRewind: 'Rewind',
};

const ZH_COPY: BranchPickerCopy = {
  groupAria: (cur, total) => `分支切换（第 ${cur} / ${total} 条）`,
  prevAria: '切换到上一条分支',
  nextAria: '切换到下一条分支',
  counterAria: (cur, total) => `当前第 ${cur} / ${total} 条分支，点击展开全部`,
  prevHint: '上一条分支',
  nextHint: '下一条分支',
  keyboardHint: '支持方向键 ← / → 切换分支',
  popoverTitle: (total) => `此轮分叉分支（共 ${total} 条）`,
  untitledBranch: (index) => `分支 #${index}`,
  stepCount: (count) => `${count} 步`,
  currentBadge: '当前',
  kindRoot: '主干',
  kindFork: '复刻',
  kindRewind: '回退',
};

function statusDotColor(status: string | null | undefined): string {
  switch ((status ?? '').toLowerCase()) {
    case 'completed':
    case 'succeeded':
    case 'ok':
      return 'var(--cx-success, var(--acf-color-success))';
    case 'running':
    case 'queued':
    case 'pending':
      return 'var(--cx-info, var(--acf-color-info))';
    case 'waiting_approval':
    case 'waiting_input':
      return 'var(--cx-warn, var(--acf-color-warning))';
    case 'failed':
    case 'error':
    case 'aborted':
    case 'budget_exceeded':
      return 'var(--cx-danger, var(--acf-color-danger))';
    default:
      return 'var(--cx-ink-3, var(--acf-color-text-tertiary))';
  }
}

function branchKindLabel(
  kind: string | null | undefined,
  copy: BranchPickerCopy,
): string | null {
  if (kind === 'root') return copy.kindRoot;
  if (kind === 'fork') return copy.kindFork;
  if (kind === 'rewind') return copy.kindRewind;
  return null;
}

function displayLabel(
  sibling: TurnBranchSibling,
  index: number,
  copy: BranchPickerCopy,
): string {
  const trimmed = sibling.label?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : copy.untitledBranch(index + 1);
}

const EXPLICIT_BTN_TRANSITION =
  'background-color var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1)), ' +
  'border-color var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1)), ' +
  'color var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1)), ' +
  'opacity var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1)), ' +
  'transform var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1))';

export const TurnBranchPicker = memo(function TurnBranchPicker({
  siblings,
  activeId,
  onSelect,
  stepSeq,
  disabled = false,
  loading = false,
  wrap = false,
  compact = true,
  className,
}: TurnBranchPickerProps) {
  const { t, i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en') ?? false;
  const copy = isEn ? EN_COPY : ZH_COPY;
  const reducedMotion = prefersReducedMotion();

  const [popoverOpen, setPopoverOpen] = useState(false);
  const [hoveredPart, setHoveredPart] = useState<'prev' | 'counter' | 'next' | null>(null);

  const total = siblings.length;
  const activeIndex = useMemo(() => {
    const idx = siblings.findIndex((item) => item.id === activeId);
    return idx >= 0 ? idx : 0;
  }, [siblings, activeId]);

  const prevIndex =
    activeIndex > 0 ? activeIndex - 1 : wrap && total > 1 ? total - 1 : null;
  const nextIndex =
    activeIndex < total - 1 ? activeIndex + 1 : wrap && total > 1 ? 0 : null;

  const isBusy = disabled || loading;

  const selectIndex = useCallback(
    (targetIndex: number | null) => {
      if (isBusy || targetIndex === null || targetIndex < 0 || targetIndex >= total) {
        return;
      }
      const target = siblings[targetIndex];
      if (!target || target.id === siblings[activeIndex]?.id) return;
      onSelect(target.id, target);
    },
    [activeIndex, isBusy, onSelect, siblings, total],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (isBusy) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        selectIndex(prevIndex);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        selectIndex(nextIndex);
      } else if (event.key === 'Home') {
        event.preventDefault();
        selectIndex(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        selectIndex(total - 1);
      }
    },
    [isBusy, nextIndex, prevIndex, selectIndex, total],
  );

  if (total <= 1) {
    return null;
  }

  const prevSibling = prevIndex !== null ? siblings[prevIndex] : null;
  const nextSibling = nextIndex !== null ? siblings[nextIndex] : null;
  const currentSibling = siblings[activeIndex];

  const renderSiblingPreviewTooltip = (
    heading: string,
    sibling: TurnBranchSibling | null,
    index: number | null,
  ) => {
    if (!sibling || index === null) return heading;
    const label = displayLabel(sibling, index, copy);
    const statusText = sibling.status ? sessionStatusLabel(t, sibling.status) : null;
    const updatedText = sibling.updatedAt ? formatDateTime(sibling.updatedAt) : null;
    const kindText = branchKindLabel(sibling.branchKind, copy);

    return (
      <div style={{ maxWidth: 260, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            fontSize: 11,
            opacity: 0.85,
          }}
        >
          <span>{heading}</span>
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>
            {index + 1} / {total}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 12 }}>
          <span
            aria-hidden="true"
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              flexShrink: 0,
              backgroundColor: statusDotColor(sibling.status),
            }}
          />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {label}
          </span>
        </div>
        {statusText || kindText || typeof sibling.stepCount === 'number' || updatedText ? (
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 6,
              fontSize: 11,
              opacity: 0.88,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {statusText ? <span>{statusText}</span> : null}
            {kindText ? <span>· {kindText}</span> : null}
            {typeof sibling.stepCount === 'number' ? (
              <span>· {copy.stepCount(sibling.stepCount)}</span>
            ) : null}
            {updatedText ? <span>· {updatedText}</span> : null}
          </div>
        ) : null}
        {sibling.preview ? (
          <div
            style={{
              fontSize: 11,
              opacity: 0.9,
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
              lineHeight: 1.4,
            }}
          >
            {sibling.preview}
          </div>
        ) : null}
      </div>
    );
  };

  const buttonHeight = compact ? 22 : 26;
  const fontSize = compact ? 11 : 12;
  const transitionStyle = reducedMotion ? 'none' : EXPLICIT_BTN_TRANSITION;

  const navBtnStyle = (part: 'prev' | 'next', btnDisabled: boolean): CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: buttonHeight,
    height: buttonHeight,
    padding: 0,
    border: 'none',
    backgroundColor:
      !btnDisabled && hoveredPart === part
        ? 'var(--cx-surface-3, var(--acf-color-neutral-bg))'
        : 'transparent',
    color: btnDisabled
      ? 'var(--acf-disabled-ink, var(--cx-ink-3))'
      : hoveredPart === part
        ? 'var(--cx-ink, var(--acf-color-text))'
        : 'var(--cx-ink-2, var(--acf-color-text-secondary))',
    cursor: btnDisabled ? 'not-allowed' : 'pointer',
    opacity: btnDisabled ? 0.55 : 1,
    fontSize: compact ? 10 : 11,
    lineHeight: 1,
    borderRadius: 'var(--acf-radius-sm, 6px)',
    transition: transitionStyle,
  });

  const popoverContent = (
    <div
      data-testid="turn-branch-popover"
      style={{
        width: 284,
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          fontSize: 12,
          fontWeight: 600,
          color: 'var(--cx-ink, var(--acf-color-text))',
          paddingBottom: 4,
          borderBottom: '1px solid var(--cx-border, var(--acf-color-border))',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <BranchesOutlined aria-hidden="true" />
          <span>{copy.popoverTitle(total)}</span>
        </span>
      </div>
      <div
        role="listbox"
        aria-label={copy.popoverTitle(total)}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          maxHeight: 240,
          overflowY: 'auto',
        }}
      >
        {siblings.map((item, idx) => {
          const isCurrent = idx === activeIndex;
          const label = displayLabel(item, idx, copy);
          const statusText = item.status ? sessionStatusLabel(t, item.status) : null;
          const updatedText = item.updatedAt ? formatDateTime(item.updatedAt) : null;
          const kindText = branchKindLabel(item.branchKind, copy);

          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={isCurrent}
              disabled={isBusy}
              data-testid={`turn-branch-option-${item.id}`}
              onClick={() => {
                setPopoverOpen(false);
                selectIndex(idx);
              }}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 3,
                width: '100%',
                textAlign: 'left',
                padding: '7px 9px',
                borderRadius: 'var(--acf-radius-sm, 6px)',
                border: isCurrent
                  ? '1px solid var(--cx-accent-line, var(--acf-color-accent-line))'
                  : '1px solid transparent',
                backgroundColor: isCurrent
                  ? 'var(--cx-accent-soft, var(--acf-color-accent-soft))'
                  : 'transparent',
                color: 'var(--cx-ink, var(--acf-color-text))',
                cursor: isBusy ? 'not-allowed' : 'pointer',
                transition: transitionStyle,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <span
                  aria-hidden="true"
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    flexShrink: 0,
                    backgroundColor: statusDotColor(item.status),
                  }}
                />
                <span
                  style={{
                    fontSize: 11,
                    fontVariantNumeric: 'tabular-nums',
                    color: 'var(--cx-ink-3, var(--acf-color-text-tertiary))',
                    flexShrink: 0,
                  }}
                >
                  {idx + 1}/{total}
                </span>
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: isCurrent ? 600 : 500,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    flex: '1 1 auto',
                  }}
                >
                  {label}
                </span>
                {isCurrent ? (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      fontSize: 10,
                      fontWeight: 600,
                      color: 'var(--cx-accent-ink, var(--acf-color-link))',
                      flexShrink: 0,
                    }}
                  >
                    <CheckOutlined aria-hidden="true" />
                    {copy.currentBadge}
                  </span>
                ) : null}
              </div>
              {statusText || kindText || typeof item.stepCount === 'number' || updatedText ? (
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 6,
                    fontSize: 11,
                    color: 'var(--cx-ink-3, var(--acf-color-text-tertiary))',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {statusText ? <span>{statusText}</span> : null}
                  {kindText ? <span>· {kindText}</span> : null}
                  {typeof item.stepCount === 'number' ? (
                    <span>· {copy.stepCount(item.stepCount)}</span>
                  ) : null}
                  {updatedText ? <span>· {updatedText}</span> : null}
                </div>
              ) : null}
              {item.preview ? (
                <div
                  style={{
                    fontSize: 11,
                    color: 'var(--cx-ink-2, var(--acf-color-text-secondary))',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {item.preview}
                </div>
              ) : null}
            </button>
          );
        })}
      </div>
      <div
        style={{
          fontSize: 11,
          color: 'var(--cx-ink-3, var(--acf-color-text-tertiary))',
          paddingTop: 2,
          borderTop: '1px solid var(--cx-border, var(--acf-color-border))',
        }}
      >
        {copy.keyboardHint}
      </div>
    </div>
  );

  const prevDisabled = isBusy || prevIndex === null;
  const nextDisabled = isBusy || nextIndex === null;

  return (
    <div
      role="group"
      tabIndex={isBusy ? -1 : 0}
      aria-label={copy.groupAria(activeIndex + 1, total)}
      data-testid="turn-branch-picker"
      data-step-seq={stepSeq}
      data-active-index={activeIndex}
      data-total={total}
      data-selection-quote-ignore="true"
      className={className}
      onKeyDown={handleKeyDown}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 1,
        padding: 1,
        borderRadius: 'var(--acf-radius-sm, 6px)',
        border: '1px solid var(--cx-border, var(--acf-color-border))',
        backgroundColor: 'var(--cx-surface-2, var(--acf-color-surface-raised))',
        color: 'var(--cx-ink-2, var(--acf-color-text-secondary))',
        userSelect: 'none',
        lineHeight: 1,
        transition: transitionStyle,
      }}
    >
      <Tooltip
        title={renderSiblingPreviewTooltip(copy.prevHint, prevSibling, prevIndex)}
        placement="top"
      >
        <button
          type="button"
          data-testid="turn-branch-prev"
          aria-label={copy.prevAria}
          disabled={prevDisabled}
          onClick={() => selectIndex(prevIndex)}
          onMouseEnter={() => setHoveredPart('prev')}
          onMouseLeave={() => setHoveredPart((p) => (p === 'prev' ? null : p))}
          style={navBtnStyle('prev', prevDisabled)}
        >
          <LeftOutlined aria-hidden="true" />
        </button>
      </Tooltip>

      <Popover
        trigger="click"
        placement="bottom"
        open={popoverOpen && !isBusy}
        onOpenChange={(nextOpen) => {
          if (!isBusy) setPopoverOpen(nextOpen);
        }}
        content={popoverContent}
      >
        <Tooltip
          title={
            popoverOpen
              ? null
              : renderSiblingPreviewTooltip(copy.keyboardHint, currentSibling, activeIndex)
          }
          placement="top"
        >
          <button
            type="button"
            data-testid="turn-branch-counter"
            aria-label={copy.counterAria(activeIndex + 1, total)}
            aria-haspopup="listbox"
            aria-expanded={popoverOpen}
            disabled={isBusy}
            onMouseEnter={() => setHoveredPart('counter')}
            onMouseLeave={() => setHoveredPart((p) => (p === 'counter' ? null : p))}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
              height: buttonHeight,
              padding: compact ? '0 6px' : '0 8px',
              border: 'none',
              borderRadius: 'var(--acf-radius-sm, 6px)',
              backgroundColor:
                !isBusy && (hoveredPart === 'counter' || popoverOpen)
                  ? 'var(--cx-surface-3, var(--acf-color-neutral-bg))'
                  : 'transparent',
              color: 'var(--cx-ink, var(--acf-color-text))',
              fontSize,
              fontWeight: 600,
              fontVariantNumeric: 'tabular-nums',
              cursor: isBusy ? 'not-allowed' : 'pointer',
              whiteSpace: 'nowrap',
              transition: transitionStyle,
            }}
          >
            {loading ? (
              <LoadingOutlined aria-hidden="true" style={{ fontSize: 11 }} />
            ) : (
              <span
                aria-hidden="true"
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  backgroundColor: statusDotColor(currentSibling?.status),
                  flexShrink: 0,
                }}
              />
            )}
            <span aria-live="polite" aria-atomic="true">
              {activeIndex + 1} / {total}
            </span>
          </button>
        </Tooltip>
      </Popover>

      <Tooltip
        title={renderSiblingPreviewTooltip(copy.nextHint, nextSibling, nextIndex)}
        placement="top"
      >
        <button
          type="button"
          data-testid="turn-branch-next"
          aria-label={copy.nextAria}
          disabled={nextDisabled}
          onClick={() => selectIndex(nextIndex)}
          onMouseEnter={() => setHoveredPart('next')}
          onMouseLeave={() => setHoveredPart((p) => (p === 'next' ? null : p))}
          style={navBtnStyle('next', nextDisabled)}
        >
          <RightOutlined aria-hidden="true" />
        </button>
      </Tooltip>
    </div>
  );
});

TurnBranchPicker.displayName = 'TurnBranchPicker';

export default TurnBranchPicker;
