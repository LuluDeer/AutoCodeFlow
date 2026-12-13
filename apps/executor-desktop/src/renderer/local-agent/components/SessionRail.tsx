/**
 * 会话栏（产品级重构）：只做会话导航。
 * 顶部只有「新会话」+ 搜索；列表按「进行中 / 最近」分组；每行只有单行标题、
 * 相对时间与状态点；删除/导出/改名收进 hover 出现的 ⋯ 菜单。
 * 常驻新建表单、导出 JSON、显示已删除等开发者控件已移除（收进 ⋯ 菜单）。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../../components/Icon';
import {
  filterSessionsByStatus,
  sessionStatusCounts,
  type LocalSessionView,
  type SessionStatusFilter,
} from '../api';
import { isActiveStatus } from '../view-model';
import { railLoadErrorKeyOf } from '../error-copy';
import { t } from './shared';
import { lt } from '../texts';
import { tSession } from '../texts-session';

/** 状态筛选项：紧凑单行，计数由当前搜索结果（Rail 收到的 sessions）推导。 */
const STATUS_FILTERS = [
  { key: 'all', textKey: 'localWb4.rail.filter.all', tone: 'all' },
  { key: 'waiting_approval', textKey: 'localWb4.rail.filter.waiting_approval', tone: 'warn' },
  { key: 'failed', textKey: 'localWb4.rail.filter.failed', tone: 'fail' },
  { key: 'succeeded', textKey: 'localWb4.rail.filter.succeeded', tone: 'ok' },
] as const;

/** 分叉标识只从 title 读取；保留导出供 IA 判断使用。 */
export function forkLabelOf(title: string | undefined): string | null {
  const text = typeof title === 'string' ? title.trim() : '';
  const match = text.match(/^分支自\s*(.+)$/);
  return match ? match[1].trim().slice(0, 80) : null;
}

function relativeTime(iso: string | undefined): string {
  if (!iso) return '';
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '';
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60_000));
  if (minutes < 1) return lt('localWb4.time.justNow');
  if (minutes < 60) return lt('localWb4.time.minutesAgo', minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return lt('localWb4.time.hoursAgo', hours);
  return lt('localWb4.time.daysAgo', Math.floor(hours / 24));
}

function statusTone(status: string | undefined): string {
  if (status === 'succeeded') return 'ok';
  if (status === 'failed' || status === 'cancelled') return 'fail';
  if (status === 'waiting_approval') return 'warn';
  if (status === 'running' || status === 'queued') return 'live';
  return 'idle';
}

/** WB-07：排队序号按当前可见列表顺序生成，读屏与视觉显示同一口径。 */
function computeQueuedPositions(sessions: LocalSessionView[]): Map<string, number> {
  const positions = new Map<string, number>();
  let count = 0;
  for (const item of sessions) {
    if (item.status === 'queued') positions.set(item.id, ++count);
  }
  return positions;
}

/**
 * CR10-03：会话列表 roving 的下一个焦点索引；非导航键返回 null。
 * 边界不循环：ArrowUp/Down 到端点即停，Home/End 直达首尾。
 */
export function nextSessionIndex(current: number, count: number, key: string): number | null {
  if (count <= 0) return null;
  const index = Math.max(0, Math.min(current, count - 1));
  switch (key) {
    case 'ArrowDown': return Math.min(index + 1, count - 1);
    case 'ArrowUp': return Math.max(index - 1, 0);
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return null;
  }
}

/**
 * CR10-03：列表唯一的 Tab 站归属——优先当前选中行；选中项被筛选隐藏或
 * selectedId=null（新建态）时落到第一条可见会话，保证列表始终恰有 1 个 Tab 站。
 */
export function resolveRovingSessionId(sessions: LocalSessionView[], selectedId: string | null): string | null {
  if (sessions.length === 0) return null;
  if (selectedId && sessions.some((item) => item.id === selectedId)) return selectedId;
  return sessions[0].id;
}

function statusAriaLabel(item: LocalSessionView, position: number | undefined): string {
  const label = t(`localWb.status.${item.status}`) || t('localWb.status.idle');
  return position
    ? lt('localWb4.rail.statusAria', `${label} · ${t('localWb4.rail.queuePosition', position)}`)
    : lt('localWb4.rail.statusAria', label);
}

/**
 * 状态不只靠颜色：运行中=旋转环+活动图标，排队中=序号徽标，
 * 等待审批=琥珀感叹号徽标，失败=红色警告图标；每个符号都有可读名称。
 * 从 SessionRail 原样提取（纯重构），props 仅传 item 与排队序号。
 */
function StatusSymbol({ item, position }: { item: LocalSessionView; position?: number }): React.JSX.Element {
  const ariaLabel = statusAriaLabel(item, position);
  const base = `wb-status-symbol is-${statusTone(item.status)}`;
  switch (item.status) {
    case 'running':
      return (
        <span className={`${base} is-running`} role="img" aria-label={ariaLabel}>
          <Icon name="activity" className="wb-status-symbol-icon" />
        </span>
      );
    case 'queued':
      return (
        <span className={`${base} is-queued`} role="img" aria-label={ariaLabel}>
          <span className="wb-status-symbol-queue" aria-hidden="true">{position ?? 1}</span>
        </span>
      );
    case 'waiting_approval':
      return (
        <span className={`${base} is-waiting`} role="img" aria-label={ariaLabel}>
          <span className="wb-status-symbol-alert" aria-hidden="true">!</span>
        </span>
      );
    case 'failed':
      return (
        <span className={`${base} is-failed`} role="img" aria-label={ariaLabel}>
          <Icon name="warning" className="wb-status-symbol-icon" />
        </span>
      );
    case 'succeeded':
      return (
        <span className={`${base} is-done`} role="img" aria-label={ariaLabel}>
          <Icon name="check-circle" className="wb-status-symbol-icon" />
        </span>
      );
    default:
      return (
        <span className={`${base} is-idle`} role="img" aria-label={ariaLabel}>
          <span className="wb-status-dot" aria-hidden="true" />
        </span>
      );
  }
}

/** 工具栏 roving：方向键/Home/End 只在 chip 之间移动焦点，激活仍走 Enter/Space/点击。 */
function moveFilterFocus(event: React.KeyboardEvent<HTMLButtonElement>, index: number): void {
  const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const buttons = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button') ?? []);
  if (buttons.length === 0) return;
  event.preventDefault();
  const last = buttons.length - 1;
  const next = event.key === 'Home'
    ? 0
    : event.key === 'End'
      ? last
      : event.key === 'ArrowLeft'
        ? (index + last) % buttons.length
        : (index + 1) % buttons.length;
  buttons[next]?.focus();
}

/** 四档状态筛选 chip：计数由当前搜索结果推导，与原内联渲染逐字一致。 */
function StatusFilterChips({ statusFilter, counts, onChange }: {
  statusFilter: SessionStatusFilter;
  counts: Record<SessionStatusFilter, number>;
  onChange: (value: SessionStatusFilter) => void;
}): React.JSX.Element {
  return (
    <>
      {STATUS_FILTERS.map((item, index) => (
        <button
          key={item.key}
          type="button"
          className={`wb-status-filter-btn is-${item.tone}`}
          data-testid={`wb-status-filter-${item.key}`}
          aria-label={`${lt(item.textKey)} ${counts[item.key]}`}
          aria-pressed={statusFilter === item.key}
          tabIndex={statusFilter === item.key ? 0 : -1}
          onKeyDown={(event) => moveFilterFocus(event, index)}
          onClick={() => onChange(item.key)}
        >
          <span>{lt(item.textKey)}</span>
          <span className="wb-status-filter-count" aria-hidden="true">{counts[item.key]}</span>
        </button>
      ))}
    </>
  );
}

/**
 * WB-14：左栏空态原因唯一口径。
 * · first-run   —— 首次使用、从未有过会话（含列表成功回填的空列表）；
 * · filtered    —— 有搜索词或状态筛选，才说「没有匹配的会话」；
 * · error       —— 会话/模型加载失败，错误卡优先，空态不叠加；
 * · deleted-last—— 确实有过会话但当前一个不剩（含删除最后一个），显示「暂无会话」+ 新建入口。
 */
export type EmptyRailReason = 'first-run' | 'filtered' | 'error' | 'deleted-last';

export function emptyRailReasonOf({
  firstRun,
  query,
  statusFilter,
  hasLoadError,
}: {
  firstRun: boolean;
  query: string;
  statusFilter: SessionStatusFilter;
  hasLoadError: boolean;
}): EmptyRailReason {
  if (hasLoadError) return 'error';
  if (query.trim() !== '' || statusFilter !== 'all') return 'filtered';
  return firstRun ? 'first-run' : 'deleted-last';
}

/** 空态：首启引导 / 无命中（含清空搜索与清空筛选出口）/ 无会话（新建入口）。 */
function RailEmptyState({
  reason,
  query,
  statusFilter,
  onQueryChange,
  onClearFilter,
  onNewSession,
}: {
  reason: EmptyRailReason;
  query: string;
  statusFilter: SessionStatusFilter;
  onQueryChange: (value: string) => void;
  onClearFilter: () => void;
  onNewSession: () => void;
}): React.JSX.Element | null {
  if (reason === 'error') return null;
  if (reason === 'first-run') {
    return (
      <div className="wb-rail-empty" data-testid="wb-rail-empty-first">
        <Icon name="spark" className="wb-rail-empty-icon" />
        <strong>{lt('localWb4.rail.emptyTitle')}</strong>
        <p>{lt('localWb4.rail.emptyBody')}</p>
      </div>
    );
  }
  if (reason === 'deleted-last') {
    return (
      <div className="wb-rail-empty" data-testid="wb-rail-empty-session" role="status">
        <Icon name="spark" className="wb-rail-empty-icon" />
        <strong>{lt('localWb4.rail.emptySessionTitle')}</strong>
        <p>{lt('localWb4.rail.emptySessionBody')}</p>
        <div className="wb-rail-empty-actions">
          <button
            type="button"
            className="btn btn-xs btn-outline"
            data-testid="wb-rail-empty-new"
            onClick={onNewSession}
          >{lt('localWb4.action.newSession')}</button>
        </div>
      </div>
    );
  }
  return (
    <div className="wb-rail-empty is-no-match" data-testid="wb-rail-no-match" role="status">
      <Icon name="search" className="wb-rail-empty-icon" />
      <strong>{lt('localWb4.rail.noMatchTitle')}</strong>
      <p>{lt('localWb4.rail.noMatchBody')}</p>
      <div className="wb-rail-empty-actions">
        {query.trim() ? (
          <button
            type="button"
            className="btn btn-xs btn-outline"
            data-testid="wb-clear-search"
            onClick={() => onQueryChange('')}
          >{lt('localWb4.rail.clearSearch')}</button>
        ) : null}
        {statusFilter !== 'all' ? (
          <button
            type="button"
            className="btn btn-xs btn-outline"
            data-testid="wb-clear-filter"
            onClick={onClearFilter}
          >{lt('localWb4.rail.clearFilter')}</button>
        ) : null}
      </div>
    </div>
  );
}

/** 关闭的 details 内容（summary 本身除外）不可聚焦，也不参与 Tab 圈闭首尾。 */
function isInClosedDetails(el: HTMLElement): boolean {
  const closed = el.closest<HTMLDetailsElement>('details:not([open])');
  if (!closed) return false;
  const summary = closed.querySelector<HTMLElement>(':scope > summary');
  return !summary || !summary.contains(el);
}

function focusableIn(root: HTMLElement): HTMLElement[] {
  const selector = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])';
  return Array.from(root.querySelectorAll<HTMLElement>(selector))
    .filter((el) => el.tabIndex >= 0
      && !el.hasAttribute('hidden')
      && el.getAttribute('aria-hidden') !== 'true'
      && el.getClientRects().length > 0
      && !isInClosedDetails(el));
}

let focusBeforeRailDrawer: HTMLElement | null = null;

export interface SessionRailProps {
  sessions: LocalSessionView[];
  selectedId: string | null;
  query: string;
  onQueryChange: (value: string) => void;
  onSelect: (id: string) => void;
  onNewSession: () => void;
  onRename: (id: string, title: string) => void;
  /** WB-13：返回实际导出文件名（失败 null/void）时，行内显示成功提示。 */
  onExport: (id: string) => void | Promise<string | null>;
  onAskDelete: (id: string) => void;
  onCancelDelete: () => void;
  onRemove: (id: string) => void;
  onRestore: (id: string) => void;
  confirmDeleteId: string | null;
  showDeleted: boolean;
  onToggleShowDeleted: () => void;
  onExportAll: () => void;
  busy: boolean;
  loading: boolean;
  listError: string | null;
  providerError?: string | null;
  onRetry?: () => void;
  panelId?: string;
  drawerOpen?: boolean;
  onClose?: () => void;
  /** CR10-01：离屏关闭态（或他抽屉打开）时整栏 inert；打开本栏抽屉时必须为 false。 */
  panelInert?: boolean;
  /** CR10-01：离屏关闭态同时从无障碍树移除（与 inert 成对使用）。 */
  panelAriaHidden?: boolean;
  /** 首启空态：左栏折叠为抽屉，抽屉内不再放第二个绿色主 CTA（顶栏保留唯一主 CTA）。 */
  emptyRail?: boolean;
  /**
   * CR-03：状态筛选上提到页面组合层。主区占位判定必须与左栏「可见会话」用同一份
   * 口径（query 由 controller 持有 + status 由这里筛选），否则两边会各算一套。
   */
  statusFilter: SessionStatusFilter;
  onStatusFilterChange: (value: SessionStatusFilter) => void;
}

/** R397 DL-06：main 侧合成错误行的稳定标记（经 preload error 白名单透传）。 */
const SESSION_READ_ERROR_MARKER = 'local_agent_session_read_error';

interface SessionRowProps {
  item: LocalSessionView;
  selected: boolean;
  tabIndex: number;
  queuedPosition?: number;
  renaming: boolean;
  renameDraft: string;
  confirming: boolean;
  busy: boolean;
  onSelect: (id: string) => void;
  onBeginRename: (item: LocalSessionView) => void;
  onRenameDraftChange: (value: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onExport: (id: string) => void | Promise<string | null>;
  onAskDelete: (id: string) => void;
  onRemove: (id: string) => void;
  onRestore: (id: string) => void;
  onCancelDelete: () => void;
  onNavigate: (event: React.KeyboardEvent<HTMLButtonElement>, id: string) => void;
}

type RowHandlers = Pick<
  SessionRowProps,
  | 'onSelect'
  | 'onBeginRename'
  | 'onRenameDraftChange'
  | 'onCommitRename'
  | 'onCancelRename'
  | 'onExport'
  | 'onAskDelete'
  | 'onRemove'
  | 'onRestore'
  | 'onCancelDelete'
  | 'onNavigate'
>;

/**
 * PERF-06：父级每次渲染都会新建回调（LocalWorkbench 的内联箭头），直接传给
 * React.memo(SessionRow) 会让 300 行全部失效。这里用 ref 保存最新实现、用
 * useMemo 返回稳定代理，行组件浅比较即可命中；代理执行时读到的仍是最新闭包。
 */
function useStableRowHandlers(handlers: RowHandlers): RowHandlers {
  const latest = useRef(handlers);
  latest.current = handlers;
  return useMemo<RowHandlers>(() => ({
    onSelect: (id) => latest.current.onSelect(id),
    onBeginRename: (item) => latest.current.onBeginRename(item),
    onRenameDraftChange: (value) => latest.current.onRenameDraftChange(value),
    onCommitRename: () => latest.current.onCommitRename(),
    onCancelRename: () => latest.current.onCancelRename(),
    onExport: (id) => latest.current.onExport(id),
    onAskDelete: (id) => latest.current.onAskDelete(id),
    onRemove: (id) => latest.current.onRemove(id),
    onRestore: (id) => latest.current.onRestore(id),
    onCancelDelete: () => latest.current.onCancelDelete(),
    onNavigate: (event, id) => latest.current.onNavigate(event, id),
  }), []);
}

/**
 * CR10-03：单行会话。会话行主体是列表唯一的 roving Tab 站（由父级传 tabIndex），
 * ⋯ 菜单 summary 退出 Tab 序（鼠标点击不变）；键盘可用 Shift+F10/ContextMenu 打开
 * 菜单并聚焦第一项，Esc 关菜单并把焦点还给行主体。双击重命名/删除确认原样保留。
 */
const SessionRow = React.memo(function SessionRow({
  item,
  selected,
  tabIndex,
  queuedPosition,
  renaming,
  renameDraft,
  confirming,
  busy,
  onSelect,
  onBeginRename,
  onRenameDraftChange,
  onCommitRename,
  onCancelRename,
  onExport,
  onAskDelete,
  onRemove,
  onRestore,
  onCancelDelete,
  onNavigate,
}: SessionRowProps): React.JSX.Element {
  const title = item.title || item.goal || t('localWb.session.untitled');
  const pending = item.status === 'waiting_approval';
  const readError = item.error === SESSION_READ_ERROR_MARKER;
  const [exportedName, setExportedName] = useState<string | null>(null);
  /** FM-01：记住删除确认的触发按钮，Esc 取消时把焦点还给同一行的原触发点。 */
  const deleteTriggerRef = useRef<HTMLElement | null>(null);

  function handleMainKeyDown(event: React.KeyboardEvent<HTMLButtonElement>): void {
    // WB-19：浏览器实际把 Shift+F10 报成 key='F10' + shiftKey=true；同时兼容
    // 部分键盘/读屏直接发 F10 或 ContextMenu。三者都打开行菜单并聚焦首项。
    if (event.key === 'F10' || event.key === 'ContextMenu') {
      event.preventDefault();
      const details = event.currentTarget.closest('li')?.querySelector<HTMLDetailsElement>('details.wb-row-menu');
      if (!details) return;
      details.open = true;
      details.querySelector<HTMLElement>('.wb-row-menu-list button')?.focus();
      return;
    }
    onNavigate(event, item.id);
  }

  function handleMenuKeyDown(event: React.KeyboardEvent<HTMLDetailsElement>): void {
    if (event.key !== 'Escape') return;
    // Esc 属于行菜单：无论开合都不要冒泡给抽屉的 Esc（避免顺手关掉整个 rail）。
    event.stopPropagation();
    if (!event.currentTarget.open) return;
    event.preventDefault();
    event.currentTarget.open = false;
    event.currentTarget.closest('li')?.querySelector<HTMLButtonElement>('.wb-session-main')?.focus();
  }

  /** WB-12：重命名输入卸载后焦点回到同一会话行主体（Enter/Esc 两条路径）。 */
  function restoreRowFocus(li: Element | null): void {
    if (!li) return;
    const focus = (): void => {
      li.querySelector<HTMLButtonElement>('.wb-session-main')?.focus();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focus);
    else focus();
  }

  /** FM-01：行内删除确认的 Esc 取消——先关确认，再在下一帧归还焦点。 */
  function cancelDeleteWithFocus(li: Element | null): void {
    const trigger = deleteTriggerRef.current;
    onCancelDelete();
    const focus = (): void => {
      const row = li;
      // 菜单按钮在 runMenuAction 里已随 details 关闭；可见的「删除触发点」是同一会话行主体。
      // 若触发按钮仍可见（例如从其它入口进入确认）则优先归还给它。
      const menuVisible = Boolean(trigger?.isConnected && trigger?.getClientRects().length
        && !trigger?.closest('details:not([open])'));
      const rowMain = row?.querySelector<HTMLButtonElement>('.wb-session-main') ?? null;
      const target = menuVisible ? trigger : rowMain;
      target?.focus();
      // 无头/菜单刚关闭时 Chromium 可能拒绝给已折叠 details 内的按钮焦点；验收 activeElement 并回退会话行。
      if (menuVisible && document.activeElement !== trigger) rowMain?.focus();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focus);
    else focus();
  }

  /** WB-04：任何菜单项动作前先关掉 details，避免菜单浮层压住删除确认/恢复目标。 */
  function runMenuAction(event: React.MouseEvent<HTMLButtonElement>, action: () => void): void {
    const details = event.currentTarget.closest('details');
    if (details) details.open = false;
    action();
  }

  /** WB-13：导出成功后把文件名留在行内，给出可见反馈（失败由全局错误条负责）。 */
  async function exportViaMenu(): Promise<void> {
    const name = await onExport(item.id);
    if (typeof name === 'string' && name) setExportedName(name);
  }

  return (
    <li
      className={`wb-session-row${selected ? ' is-active' : ''}${item.deletedAt ? ' is-deleted' : ''}`}
      data-session-id={item.id}
    >
      {renaming ? (
        <form
          className="wb-rename-form"
          onSubmit={(e) => {
            e.preventDefault();
            const li = e.currentTarget.closest('li');
            onCommitRename();
            restoreRowFocus(li);
          }}
        >
          <input
            autoFocus
            value={renameDraft}
            maxLength={120}
            aria-label={t('localWb.session.rename')}
            onChange={(e) => onRenameDraftChange(e.target.value)}
            onBlur={onCommitRename}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.stopPropagation();
              const li = e.currentTarget.closest('li');
              onCancelRename();
              restoreRowFocus(li);
            }}
          />
        </form>
      ) : (
        <>
          <button
            type="button"
            className="wb-session-main"
            tabIndex={tabIndex}
            aria-current={selected ? 'true' : undefined}
            onClick={() => onSelect(item.id)}
            onDoubleClick={() => onBeginRename(item)}
            onKeyDown={handleMainKeyDown}
          >
            <StatusSymbol item={item} position={queuedPosition} />
            <span className="wb-session-title" title={title}>{title}</span>
            {item.deletedAt ? <span className="wb-deleted-badge">{lt('localWb4.rail.deleted')}</span> : null}
            {readError ? (
              <span className="wb-read-error-badge" data-testid="wb-session-read-error-badge" title={lt('localWb4.rail.readErrorBody')}>
                {lt('localWb4.rail.readError')}
              </span>
            ) : null}
            {pending ? <span className="wb-pending-badge">{lt('localWb4.rail.pending')}</span> : null}
            <span className="wb-session-time">{relativeTime(item.updatedAt)}</span>
          </button>

          <details
            className="wb-row-menu"
            onKeyDown={handleMenuKeyDown}
            onToggle={(e) => {
              // 行级 z-index 只在菜单打开期间抬升；关掉即恢复，避免已删除行
              // 的 opacity stacking context 让「恢复」菜单项落到下一行下面（WB-05）。
              e.currentTarget.closest('li')?.classList.toggle('is-menu-open', e.currentTarget.open);
            }}
          >
            <summary
              tabIndex={-1}
              aria-label={lt('localWb4.rail.more')}
              title={lt('localWb4.rail.more')}
            >⋯</summary>
            <div className="wb-row-menu-list">
              {item.deletedAt ? (
                <button type="button" onClick={(e) => runMenuAction(e, () => onRestore(item.id))}>{tSession('localWb3.session.restore')}</button>
              ) : readError ? (
                <button
                  type="button"
                  className="is-danger"
                  disabled={busy}
                  onClick={(e) => {
                    deleteTriggerRef.current = e.currentTarget;
                    runMenuAction(e, () => onAskDelete(item.id));
                  }}
                >{t('localWb.session.delete')}</button>
              ) : (
                <>
                  <button type="button" onClick={(e) => runMenuAction(e, () => onBeginRename(item))}>{tSession('localWb3.session.rename')}</button>
                  <button type="button" onClick={(e) => runMenuAction(e, () => { void exportViaMenu(); })}>{tSession('localWb3.session.export')}</button>
                  <button
                    type="button"
                    className="is-danger"
                    disabled={busy}
                    onClick={(e) => {
                      deleteTriggerRef.current = e.currentTarget;
                      runMenuAction(e, () => onAskDelete(item.id));
                    }}
                  >{t('localWb.session.delete')}</button>
                </>
              )}
            </div>
          </details>

          {exportedName ? (
            <div className="wb-session-export-hint" role="status" data-testid="wb-export-feedback">
              {lt('localWb4.export.done', exportedName)}
            </div>
          ) : null}

          {confirming ? (
            <div
              className="wb-row-confirm"
              role="group"
              aria-label={t('localWb.session.confirmDelete')}
              onKeyDown={(e) => {
                if (e.key !== 'Escape' || e.defaultPrevented) return;
                // FM-01：Esc 只关行内确认，不冒泡给抽屉的 Esc 关闭逻辑。
                e.preventDefault();
                e.stopPropagation();
                cancelDeleteWithFocus(e.currentTarget.closest('li'));
              }}
            >
              <span id={`wb-delete-hint-${item.id}`}>{t('localWb.session.confirmDelete')}</span>
              <button type="button" className="btn btn-xs btn-primary" disabled={busy} aria-describedby={`wb-delete-hint-${item.id}`} onClick={() => onRemove(item.id)}>
                {t('localWb.action.confirm')}
              </button>
              <button type="button" className="btn btn-xs btn-outline" autoFocus onClick={onCancelDelete}>
                {t('localWb.action.cancel')}
              </button>
            </div>
          ) : null}
        </>
      )}
    </li>
  );
});

export default function SessionRail({
  sessions,
  selectedId,
  query,
  onQueryChange,
  onSelect,
  onNewSession,
  onRename,
  onExport,
  onAskDelete,
  onCancelDelete,
  onRemove,
  onRestore,
  confirmDeleteId,
  showDeleted,
  onToggleShowDeleted,
  onExportAll,
  busy,
  loading,
  listError,
  providerError,
  onRetry,
  panelId,
  drawerOpen = false,
  onClose,
  panelInert = false,
  panelAriaHidden = false,
  emptyRail = false,
  statusFilter,
  onStatusFilterChange,
}: SessionRailProps): React.JSX.Element {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const railLoadErrorKey = railLoadErrorKeyOf(listError, providerError);
  const emptyRailReason = emptyRailReasonOf({
    firstRun: emptyRail,
    query,
    statusFilter,
    hasLoadError: Boolean(listError || providerError),
  });

  /** 状态筛选由页面组合层持有（CR-03：主区占位要读同一份可见结果）；query 仍在 controller。 */
  const statusCounts = useMemo(() => sessionStatusCounts(sessions), [sessions]);
  const visibleSessions = useMemo(() => filterSessionsByStatus(sessions, statusFilter), [sessions, statusFilter]);
  const active = useMemo(() => visibleSessions.filter((s) => isActiveStatus(s.status)), [visibleSessions]);
  const recent = useMemo(() => visibleSessions.filter((s) => !isActiveStatus(s.status)), [visibleSessions]);

  // WB-07：排队序号按当前可见列表顺序生成（纯函数原样提取，读屏/视觉同一口径）。
  const queuedPositions = useMemo(() => computeQueuedPositions(visibleSessions), [visibleSessions]);
  // CR10-03：roving 顺序 = 实际渲染顺序（进行中分组在前、最近分组在后）。
  const rovingSessions = useMemo(() => [...active, ...recent], [active, recent]);
  const rovingId = resolveRovingSessionId(rovingSessions, selectedId);

  /**
   * REG-02：状态筛选 / 搜索把当前选中会话过滤掉后，自动选中第一条可见会话，
   * 避免左栏只剩失败行、主区还停在已隐藏的旧会话。selectedId=null 是用户主动
   * 「新会话」态，不抢选；可见结果为空时这里不动选中（CR-03 起由页面组合层把
   * 主区换成「当前会话被筛选隐藏」占位，不再让旧会话内容留在主区）。
   */
  useEffect(() => {
    if (!selectedId || sessions.length === 0) return;
    const next = filterSessionsByStatus(sessions, statusFilter);
    if (next.length === 0 || next.some((item) => item.id === selectedId)) return;
    onSelect(next[0].id);
  }, [sessions, statusFilter, selectedId, onSelect]);

  /**
   * CR10-01：aria-modal 抽屉的 Esc 兜底。正常情况下 Esc 由 aside 的
   * handleDrawerKey 处理；若焦点因浏览器/用户点击落到栏外，document 监听仍能关闭
   * 抽屉（handleDrawerKey 已 stopPropagation，不会双触发）。
   */
  useEffect(() => {
    if (!drawerOpen || typeof document === 'undefined') return undefined;
    const onDocumentKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      onClose?.();
    };
    document.addEventListener('keydown', onDocumentKeyDown);
    return () => document.removeEventListener('keydown', onDocumentKeyDown);
  }, [drawerOpen, onClose]);

  /** 状态 chip 的即时联动：先按新筛选档位判断，再交给上面的 effect 兜底 query 变化。 */
  function changeStatusFilter(value: SessionStatusFilter): void {
    onStatusFilterChange(value);
    const next = filterSessionsByStatus(sessions, value);
    if (!selectedId || next.length === 0 || next.some((item) => item.id === selectedId)) return;
    onSelect(next[0].id);
  }

  function beginRename(item: LocalSessionView): void {
    setRenamingId(item.id);
    setRenameDraft(item.title || item.goal || '');
  }
  function commitRename(): void {
    const id = renamingId;
    const title = renameDraft.trim();
    setRenamingId(null);
    if (id && title) onRename(id, title);
  }

  /** CR10-03：方向键/Home/End 移动 roving 焦点，并同步选中（onSelect）。 */
  function moveSessionFocus(event: React.KeyboardEvent<HTMLButtonElement>, itemId: string): void {
    const current = rovingSessions.findIndex((item) => item.id === itemId);
    const next = nextSessionIndex(current, rovingSessions.length, event.key);
    if (next === null) return;
    event.preventDefault();
    if (next === current) return;
    const target = rovingSessions[next];
    onSelect(target.id);
    document
      .querySelector<HTMLButtonElement>(`[data-testid="wb-rail"] [data-session-id="${CSS.escape(target.id)}"] .wb-session-main`)
      ?.focus();
  }

  function cancelRename(): void {
    setRenamingId(null);
  }

  /** PERF-06：稳定行回调代理（见 useStableRowHandlers），浅比较才能真正跳过 300 行。 */
  const rowHandlers = useStableRowHandlers({
    onSelect,
    onBeginRename: beginRename,
    onRenameDraftChange: setRenameDraft,
    onCommitRename: commitRename,
    onCancelRename: cancelRename,
    onExport,
    onAskDelete,
    onRemove,
    onRestore,
    onCancelDelete,
    onNavigate: moveSessionFocus,
  });

  function handleDrawerKey(event: React.KeyboardEvent<HTMLElement>): void {
    if (!drawerOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose?.();
      return;
    }
    if (event.key !== 'Tab') return;
    const node = event.currentTarget;
    const items = focusableIn(node);
    if (items.length === 0) {
      event.preventDefault();
      node.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === node)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function handlePanelRef(node: HTMLElement | null): void {
    if (!node) return;
    if (drawerOpen) {
      if (!node.contains(document.activeElement)) {
        const activeEl = document.activeElement;
        focusBeforeRailDrawer = activeEl instanceof HTMLElement ? activeEl : null;
        node.focus();
      }
      return;
    }
    if (focusBeforeRailDrawer?.isConnected) {
      focusBeforeRailDrawer.focus();
      focusBeforeRailDrawer = null;
    }
  }

  const panelProps = {
    id: panelId,
    ref: handlePanelRef,
    tabIndex: drawerOpen ? -1 : undefined,
    inert: panelInert ? true : undefined,
    'aria-hidden': panelAriaHidden ? 'true' : undefined,
    role: drawerOpen ? 'dialog' : undefined,
    'aria-modal': drawerOpen ? true : undefined,
    'aria-label': lt('localWb4.action.sessions'),
    onKeyDown: drawerOpen ? handleDrawerKey : undefined,
  } as const;

  function renderRow(item: LocalSessionView): React.JSX.Element {
    return (
      <SessionRow
        key={item.id}
        item={item}
        selected={selectedId === item.id}
        tabIndex={item.id === rovingId ? 0 : -1}
        queuedPosition={queuedPositions.get(item.id)}
        renaming={renamingId === item.id}
        renameDraft={renameDraft}
        confirming={confirmDeleteId === item.id}
        busy={busy}
        {...rowHandlers}
      />
    );
  }

  if (loading) {
    return (
      <aside {...panelProps} className="wb-rail" data-testid="wb-rail" aria-busy="true">
        <div className="wb-skeleton" data-testid="wb-loading-rail">
          <span className="wb-skeleton-line is-lg" />
          <span className="wb-skeleton-line" />
          <span className="wb-skeleton-line is-sm" />
        </div>
      </aside>
    );
  }

  return (
    <aside {...panelProps} className="wb-rail" data-testid="wb-rail">
      <div className="wb-rail-top">
        {emptyRail ? null : (
          <button
            type="button"
            className="btn btn-sm btn-primary wb-rail-new"
            disabled={busy}
            onClick={onNewSession}
          >
            <Icon name="spark" className="icon-xs" />
            {lt('localWb4.action.newSession')}
          </button>
        )}
        <input
          className="wb-search"
          type="search"
          data-testid="wb-search"
          value={query}
          placeholder={tSession('localWb3.search.placeholder')}
          aria-label={tSession('localWb3.search.placeholder')}
          onChange={(e) => onQueryChange(e.target.value)}
        />
        <div
          className="wb-status-filter"
          role="toolbar"
          aria-orientation="horizontal"
          aria-label={lt('localWb4.rail.filter.label')}
          data-testid="wb-status-filter"
        >
          <StatusFilterChips statusFilter={statusFilter} counts={statusCounts} onChange={changeStatusFilter} />
        </div>
      </div>

      {railLoadErrorKey ? (
        <div
          className="wb-alert is-error"
          role="alert"
          data-testid={providerError && !listError ? 'wb-provider-error' : 'wb-rail-load-error'}
        >
          <span>{lt(railLoadErrorKey)}</span>
          {onRetry ? (
            <button
              type="button"
              className="btn btn-xs btn-outline"
              data-testid="wb-provider-retry"
              onClick={onRetry}
            >{lt(providerError && !listError ? 'localWb4.rail.providerRetry' : 'localWb4.action.retry')}</button>
          ) : null}
        </div>
      ) : null}

      <div className="wb-rail-list">
        {visibleSessions.length === 0 ? (
          // WB-03/WB-14：列表加载失败时错误优先——不要再叠加「没有匹配的会话」空态，
          // 否则用户会把失败误读成筛选零命中；无搜索/筛选时也绝不显示 no-match。
          emptyRailReason === 'error' ? null : (
            <RailEmptyState
              reason={emptyRailReason}
              query={query}
              statusFilter={statusFilter}
              onQueryChange={onQueryChange}
              onClearFilter={() => changeStatusFilter('all')}
              onNewSession={onNewSession}
            />
          )
        ) : (
          <>
            {active.length > 0 ? (
              <section className="wb-group">
                <h2 className="wb-group-title">{lt('localWb4.rail.active')}</h2>
                <ul className="wb-group-list">{active.map(renderRow)}</ul>
              </section>
            ) : null}
            {recent.length > 0 ? (
              <section className="wb-group">
                <h2 className="wb-group-title">{lt('localWb4.rail.recent')}</h2>
                <ul className="wb-group-list">{recent.map(renderRow)}</ul>
              </section>
            ) : null}
          </>
        )}
      </div>

      {/* 高级维护入口收进 rail 底部，不再常驻工具条。 */}
      <details className="wb-rail-advanced">
        <summary aria-label={lt('localWb4.aria.advancedOps')}>{lt('localWb4.rail.advanced')}</summary>
        <div className="wb-rail-advanced-list">
          <button type="button" onClick={onExportAll} disabled={busy || sessions.length === 0}>
            {tSession('localWb3.session.exportAll')}
          </button>
          <button type="button" aria-pressed={showDeleted} onClick={onToggleShowDeleted}>
            {showDeleted ? tSession('localWb3.session.hideDeleted') : tSession('localWb3.session.showDeleted')}
          </button>
        </div>
      </details>
    </aside>
  );
}
