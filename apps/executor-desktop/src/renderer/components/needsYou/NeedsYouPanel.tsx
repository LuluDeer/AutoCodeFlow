/**
 * 「待我处理」队列入口与折叠分组。
 *
 * 交互边界：
 *  - 同一会话 / 同一员工的重复事件折成一行；2 分钟窗口内多员工事件聚为可展开爆发组；
 *  - 行状态显式区分 等待 / 已允许 / 已拒绝 / 已处理，裁决失败回退至可重试态并显示原因；
 *  - 行内可展开审批详情，直接执行既有 allow_once / reject_once 或深链到所属会话；
 *  - 打开列表不自动已读：只有显式「标记已读 / 全部已读」才更新 seen 水位。
 */
import React, { useId, useMemo, useRef, useState } from 'react';
import { ChevronRight, Inbox, TriangleAlert } from 'lucide-react';
import '../../styles/needs-you.css';
import { needsYouT } from './texts-needs-you';
import {
  canDecideNeedsYou,
  classifyNeedsYouDecideFailure,
  foldNeedsYouItems,
  markNeedsYouSeen,
  needsYouDisplayStatus,
  needsYouRowStateOf,
  needsYouSeenKeyOf,
  needsYouUnreadIds,
  nextNeedsYouRowState,
  toNeedsYouSeenSet,
  type NeedsYouDecision,
  type NeedsYouFoldedRow,
  type NeedsYouGroup,
  type NeedsYouItem,
  type NeedsYouRowState,
  type NeedsYouStatus,
} from './needs-you-model';

export interface NeedsYouDecisionResult {
  ok: boolean;
  error?: string;
}

export type NeedsYouDecideResult = boolean | NeedsYouDecisionResult;

export interface NeedsYouPanelProps {
  items: readonly NeedsYouItem[];
  /** 受控已读水位；缺省用组件内部 state（仍只在显式已读时更新）。 */
  seenIds?: readonly string[];
  onSeenChange?: (next: string[]) => void;
  /** 由调用方复用既有 allow_once / reject_once 裁决入口（如 decideApproval）。 */
  onDecide?: (
    item: NeedsYouItem,
    decision: NeedsYouDecision,
    reason?: string,
  ) => Promise<NeedsYouDecideResult> | NeedsYouDecideResult;
  /** 深链到所属会话。 */
  onOpenSession?: (sessionId: string) => void;
  /** 队列初始展开状态（默认收起）；打开本身绝不标记已读。 */
  defaultOpen?: boolean;
  /** R79：聚合来源最近一次读失败 ⇒ 显示「可能已过期」，不把旧值冒充实时。 */
  stale?: boolean;
  /** R79：陈旧提示条上的「重试」（重新读取各来源）。 */
  onRetry?: () => void;
  /** R80-U3（D-7）：裁决被判「已失效」后请求重新对齐服务端审批真值。 */
  onRefreshTruth?: () => void;
  className?: string;
}

function statusLabel(status: NeedsYouStatus): string {
  switch (status) {
    case 'allowed': return needsYouT('needsYou.status.allowed');
    case 'rejected': return needsYouT('needsYou.status.rejected');
    case 'handled': return needsYouT('needsYou.status.handled');
    default: return needsYouT('needsYou.status.waiting');
  }
}

function clockText(iso: string | null): string {
  if (typeof iso !== 'string' || iso.trim() === '') return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function rowTitle(row: NeedsYouFoldedRow): string {
  // 全会话聚合行优先展示会话列表补上的 sessionLabel，缺省退回服务端标题。
  const title = row.primary.sessionLabel ?? row.latest.sessionLabel
    ?? row.primary.sessionTitle ?? row.latest.sessionTitle;
  return typeof title === 'string' && title.trim() !== '' ? title : needsYouT('needsYou.sessionFallback');
}

interface NeedsYouRowViewProps {
  row: NeedsYouFoldedRow;
  state: NeedsYouRowState;
  isOpen: boolean;
  unread: boolean;
  hasDecider: boolean;
  onToggle: () => void;
  onDecide: (decision: NeedsYouDecision) => void;
  onOpenSession?: (sessionId: string) => void;
  onMarkRead: () => void;
}

function NeedsYouRowView({
  row,
  state,
  isOpen,
  unread,
  hasDecider,
  onToggle,
  onDecide,
  onOpenSession,
  onMarkRead,
}: NeedsYouRowViewProps): React.JSX.Element {
  const status = needsYouDisplayStatus(row.status, state.phase);
  const waiting = row.status === 'waiting' && status === 'waiting';
  const busy = state.phase === 'submitting';
  const canAct = waiting && canDecideNeedsYou(state.phase) && hasDecider;
  return (
      <li
        className="wb-needs-you__row"
        data-testid={`needs-you-row-${row.key}`}
        data-status={status}
        data-unread={unread ? 'true' : 'false'}
      >
        <div className="wb-needs-you__main">
          <span className="wb-needs-you__title" title={rowTitle(row)}>{rowTitle(row)}</span>
          <span className={`wb-needs-you__status wb-needs-you__status--${status}`} data-testid={`needs-you-status-${row.key}`}>
            {statusLabel(status)}
          </span>
          {row.count > 1 ? (
            <span className="wb-needs-you__count" title={needsYouT('needsYou.folded', row.count)}>
              {row.count}
            </span>
          ) : null}
          {unread ? <span className="wb-needs-you__unread-dot" aria-hidden="true" /> : null}
          <span className="wb-needs-you__actions">
            <button
              type="button"
              className="wb-needs-you__btn"
              data-testid={`needs-you-detail-toggle-${row.key}`}
              aria-expanded={isOpen}
              aria-label={isOpen ? needsYouT('needsYou.action.collapse') : needsYouT('needsYou.action.expand')}
              onClick={onToggle}
            >
              {isOpen ? '−' : '+'}
            </button>
          </span>
        </div>
        {row.latest.employeeName ? (
          <div className="wb-needs-you__row-meta">
            <span className="wb-needs-you__meta" title={row.latest.employeeName}>{row.latest.employeeName}</span>
          </div>
        ) : null}
        {isOpen ? (
          <div className="wb-needs-you__details" data-testid={`needs-you-details-${row.key}`}>
            <dl className="wb-needs-you__dl">
              <dt>{needsYouT('needsYou.field.tool')}</dt>
              <dd title={row.primary.toolName || undefined}>{row.primary.toolName || '—'}</dd>
              <dt>{needsYouT('needsYou.field.reason')}</dt>
              <dd>{row.primary.reason || '—'}</dd>
              <dt>{needsYouT('needsYou.field.preview')}</dt>
              <dd>{row.primary.preview || '—'}</dd>
              <dt>{needsYouT('needsYou.field.createdAt')}</dt>
              <dd>{clockText(row.primary.createdAt)}</dd>
            </dl>
            {row.count > 1 ? (
              <ul className="wb-needs-you__subitems">
                {row.items.map((entry) => (
                  <li key={entry.id} className="wb-needs-you__subitem">
                    <span>{entry.toolName}</span>
                    <span>{statusLabel(entry.status)}</span>
                    <span className="wb-needs-you__meta">{clockText(entry.createdAt)}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="wb-needs-you__action-row">
              {waiting ? (
                <>
                  <button
                    type="button"
                    className="wb-needs-you__btn wb-needs-you__btn--primary"
                    data-testid={`needs-you-allow-${row.key}`}
                    disabled={!canAct || busy}
                    aria-busy={busy}
                    onClick={() => onDecide('allow_once')}
                  >
                    {busy ? needsYouT('needsYou.submitting') : needsYouT('needsYou.action.allowOnce')}
                  </button>
                  <button
                    type="button"
                    className="wb-needs-you__btn wb-needs-you__btn--danger"
                    data-testid={`needs-you-reject-${row.key}`}
                    disabled={!canAct || busy}
                    onClick={() => onDecide('reject_once')}
                  >
                    {needsYouT('needsYou.action.rejectOnce')}
                  </button>
                </>
              ) : null}
              {onOpenSession && row.latest.sessionId ? (
                <button
                  type="button"
                  className="wb-needs-you__btn"
                  data-testid={`needs-you-open-${row.key}`}
                  onClick={() => onOpenSession?.(row.latest.sessionId)}
                >
                  {needsYouT('needsYou.action.openSession')}
                </button>
              ) : null}
              {unread ? (
                <button
                  type="button"
                  className="wb-needs-you__btn"
                  data-testid={`needs-you-read-${row.key}`}
                  onClick={onMarkRead}
                >
                  {needsYouT('needsYou.markRead')}
                </button>
              ) : null}
            </div>
            {state.phase === 'error' && state.error ? (
              <p className="wb-needs-you__error" role="alert" data-testid={`needs-you-error-${row.key}`}>
                {needsYouT('needsYou.error.decide', state.error)}
              </p>
            ) : null}
          </div>
        ) : null}
      </li>
  );
}

export function NeedsYouPanel({
  items,
  seenIds,
  onSeenChange,
  onDecide,
  onOpenSession,
  defaultOpen = false,
  stale = false,
  onRetry,
  onRefreshTruth,
  className,
}: NeedsYouPanelProps): React.JSX.Element {
  const [open, setOpen] = useState(defaultOpen);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const contentId = useId();
  const [localSeen, setLocalSeen] = useState<string[]>(() => [...(seenIds ?? [])]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [rowStates, setRowStates] = useState<Record<string, NeedsYouRowState>>({});
  const [decidedKeys, setDecidedKeys] = useState<ReadonlySet<string>>(() => new Set());
  /** R80-U3（D-7）：裁决被判「已失效」的条目 id —— 先从视图移除，等真值刷新对齐。 */
  const [goneIds, setGoneIds] = useState<string[]>([]);
  const effectiveSeen = seenIds ?? localSeen;
  const visibleItems = useMemo(
    () => items.filter((it) => Boolean(it) && !goneIds.includes(it.id)),
    [items, goneIds],
  );

  const unreadSet = useMemo(
    () => toNeedsYouSeenSet(needsYouUnreadIds(visibleItems, effectiveSeen)),
    [visibleItems, effectiveSeen],
  );
  const groups = useMemo(() => foldNeedsYouItems(visibleItems), [visibleItems]);
  const unreadCount = useMemo(
    () => visibleItems.reduce((sum, item) => (item && unreadSet.has(item.id) ? sum + 1 : sum), 0),
    [visibleItems, unreadSet],
  );
  // 已读不是裁决。刚提交成功、但来源还没刷新的单据也不再算等待。
  const pendingCount = visibleItems.filter((item) =>
    item.status === 'waiting' && !decidedKeys.has(needsYouSeenKeyOf(item)),
  ).length;
  const unreadLabel = needsYouT('needsYou.unread', unreadCount);
  const pendingLabel = needsYouT('needsYou.pending', pendingCount);
  const summaryLabel = pendingCount > 0 ? pendingLabel : unreadCount > 0 ? unreadLabel : null;
  const queueLabel = [needsYouT('needsYou.title'), unreadLabel, pendingLabel, stale ? needsYouT('needsYou.stale') : null]
    .filter(Boolean).join(', ');

  function closeQueue(): void {
    toggleRef.current?.focus();
    setOpen(false);
  }

  function applySeen(next: string[]): void {
    if (onSeenChange) onSeenChange(next);
    else setLocalSeen(next);
  }

  function markIdsRead(ids: readonly string[]): void {
    if (ids.length === 0) return;
    const next = markNeedsYouSeen(effectiveSeen, ids);
    if (next.length === effectiveSeen.length) return;
    applySeen(next);
  }

  function toggle(key: string): void {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  /** R80-U3（D-7）：已失效的审批单 —— 从视图移除并请求重新对齐服务端真值。 */
  function dropStaleRow(row: NeedsYouFoldedRow, target: NeedsYouItem): void {
    setGoneIds((prev) => (prev.includes(target.id) ? prev : [...prev, target.id]));
    setRowStates((prev) => {
      if (!(row.key in prev)) return prev;
      const next = { ...prev };
      delete next[row.key];
      return next;
    });
    onRefreshTruth?.();
  }

  async function submitDecision(row: NeedsYouFoldedRow, decision: NeedsYouDecision): Promise<void> {
    if (!onDecide) return;
    const current = rowStates[row.key] ?? needsYouRowStateOf(row.status);
    if (row.status !== 'waiting' || !canDecideNeedsYou(current.phase)) return;
    const target = row.primary;
    setRowStates((prev) => ({ ...prev, [row.key]: nextNeedsYouRowState(current, { type: 'decide', decision }) }));
    try {
      const result = await onDecide(target, decision);
      const ok = typeof result === 'boolean' ? result : result.ok === true;
      const error = typeof result === 'boolean' ? undefined : result.error;
      if (!ok && classifyNeedsYouDecideFailure(error) === 'stale') {
        // 已失效（已被处置 / 不存在）：重试没有意义 —— 移除该条并请求真值对齐。
        dropStaleRow(row, target);
        return;
      }
      if (ok) setDecidedKeys((prev) => new Set(prev).add(needsYouSeenKeyOf(target)));
      setRowStates((prev) => {
        const base = prev[row.key] ?? current;
        return {
          ...prev,
          [row.key]: ok
            ? nextNeedsYouRowState(base, { type: 'succeeded', decision })
            : nextNeedsYouRowState(base, { type: 'failed', message: error || needsYouT('needsYou.error.generic') }),
        };
      });
    } catch (err: unknown) {
      const message = err instanceof Error && err.message ? err.message : needsYouT('needsYou.error.generic');
      if (classifyNeedsYouDecideFailure(message) === 'stale') {
        dropStaleRow(row, target);
        return;
      }
      setRowStates((prev) => ({
        ...prev,
        [row.key]: nextNeedsYouRowState(prev[row.key] ?? current, { type: 'failed', message }),
      }));
    }
  }

  function renderRow(row: NeedsYouFoldedRow): React.JSX.Element {
    return (
      <NeedsYouRowView
        row={row}
        state={rowStates[row.key] ?? needsYouRowStateOf(row.status)}
        isOpen={expanded[row.key] === true}
        unread={row.items.some((item) => unreadSet.has(item.id))}
        hasDecider={Boolean(onDecide)}
        onToggle={() => toggle(row.key)}
        onDecide={(decision) => { void submitDecision(row, decision); }}
        onOpenSession={onOpenSession}
        onMarkRead={() => markIdsRead(row.items.map((entry) => needsYouSeenKeyOf(entry)))}
      />
    );
  }

  function renderGroup(group: NeedsYouGroup): React.JSX.Element {
    if (group.kind === 'row') return renderRow(group);
    const isOpen = expanded[group.key] === true;
    return (
      <li key={group.key} className="wb-needs-you__burst" data-testid={`needs-you-burst-${group.key}`}>
        <button
          type="button"
          className="wb-needs-you__burst-toggle"
          data-testid={`needs-you-burst-toggle-${group.key}`}
          aria-expanded={isOpen}
          onClick={() => toggle(group.key)}
        >
          <span className="wb-needs-you__status wb-needs-you__status--waiting">{needsYouT('needsYou.status.waiting')}</span>
          <span>{isOpen
            ? needsYouT('needsYou.action.collapseBurst')
            : needsYouT('needsYou.action.expandBurst', group.employeeCount, group.count)}</span>
        </button>
        {isOpen ? (
          <ul className="wb-needs-you__burst-list" data-testid={`needs-you-burst-list-${group.key}`}>
            {group.rows.map((row) => renderRow(row))}
          </ul>
        ) : null}
      </li>
    );
  }

  return (
    <section
      className={`wb-needs-you${className ? ` ${className}` : ''}`}
      data-testid="needs-you-panel"
      data-open={open ? 'true' : 'false'}
      onKeyDown={(event) => {
        if (!open || event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        closeQueue();
      }}
    >
      <button
        ref={toggleRef}
        type="button"
        className="wb-needs-you__toggle"
        data-testid="needs-you-toggle"
        aria-expanded={open}
        aria-controls={contentId}
        aria-label={queueLabel}
        title={queueLabel}
        onClick={() => { if (open) closeQueue(); else setOpen(true); }}
      >
        <Inbox className="wb-needs-you__icon" aria-hidden="true" />
        <span className="wb-needs-you__heading">{needsYouT('needsYou.title')}</span>
        {stale ? <TriangleAlert className="wb-needs-you__stale-icon" aria-hidden="true" /> : null}
        {summaryLabel ? (
          <span
            className="wb-needs-you__summary"
            data-testid="needs-you-summary"
            data-kind={pendingCount > 0 ? 'pending' : 'unread'}
          >
            {summaryLabel}
          </span>
        ) : null}
        <ChevronRight className="wb-needs-you__chevron" aria-hidden="true" />
      </button>
      <div id={contentId} className="wb-needs-you__content" data-testid="needs-you-content" hidden={!open}>
        {open ? (
          <>
            <div className="wb-needs-you__tools">
              <span data-testid="needs-you-unread">{unreadLabel}</span>
              <button
                type="button"
                className="wb-needs-you__btn"
                data-testid="needs-you-mark-all-read"
                disabled={unreadCount === 0}
                onClick={() => markIdsRead(visibleItems.map((item) => needsYouSeenKeyOf(item)))}
              >
                {needsYouT('needsYou.markAllRead')}
              </button>
            </div>
            {stale ? (
              <div className="wb-needs-you__stale" role="status" data-testid="needs-you-stale">
                <span className="wb-needs-you__stale-text">{needsYouT('needsYou.stale')}</span>
                {onRetry ? (
                  <button
                    type="button"
                    className="wb-needs-you__btn"
                    data-testid="needs-you-stale-retry"
                    onClick={onRetry}
                  >
                    {needsYouT('needsYou.staleRetry')}
                  </button>
                ) : null}
              </div>
            ) : null}
            {groups.length > 0 ? (
              <ul className="wb-needs-you__list" data-testid="needs-you-list">
                {groups.map((group) => renderGroup(group))}
              </ul>
            ) : (
              <p className="wb-needs-you__empty" data-testid="needs-you-empty">{needsYouT('needsYou.empty')}</p>
            )}
          </>
        ) : null}
      </div>
    </section>
  );
}

export default NeedsYouPanel;
