/**
 * 会话栏（产品级重构）：只做会话导航。
 * 顶部只有「新会话」+ 搜索；列表按「进行中 / 最近」分组；每行只有单行标题、
 * 相对时间与状态点；删除/导出/改名收进 hover 出现的 ⋯ 菜单。
 * 常驻新建表单、导出 JSON、显示已删除等开发者控件已移除（收进 ⋯ 菜单）。
 */
import React, { useState } from 'react';
import Icon from '../../components/Icon';
import type { LocalSessionView } from '../api';
import { isActiveStatus } from '../view-model';
import { t } from './shared';
import { lt } from '../texts';
import { tSession } from '../texts-session';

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

function focusableIn(root: HTMLElement): HTMLElement[] {
  const selector = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])';
  return Array.from(root.querySelectorAll<HTMLElement>(selector))
    .filter((el) => !el.hasAttribute('hidden') && el.getAttribute('aria-hidden') !== 'true');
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
  onExport: (id: string) => void;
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
  /** 首启空态：左栏折叠为抽屉，抽屉内不再放第二个绿色主 CTA（顶栏保留唯一主 CTA）。 */
  emptyRail?: boolean;
}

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
  emptyRail = false,
}: SessionRailProps): React.JSX.Element {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const active = sessions.filter((s) => isActiveStatus(s.status));
  const recent = sessions.filter((s) => !isActiveStatus(s.status));

  // WB-07：排队序号按当前可见列表顺序生成，读屏与视觉显示同一口径。
  const queuedPositions = new Map<string, number>();
  let queuedCount = 0;
  for (const item of sessions) {
    if (item.status === 'queued') queuedPositions.set(item.id, ++queuedCount);
  }

  function statusAria(item: LocalSessionView): string {
    const label = t(`localWb.status.${item.status}`) || t('localWb.status.idle');
    const position = queuedPositions.get(item.id);
    return position
      ? lt('localWb4.rail.statusAria', `${label} · ${t('localWb4.rail.queuePosition', position)}`)
      : lt('localWb4.rail.statusAria', label);
  }

  /**
   * 状态不只靠颜色：运行中=旋转环+活动图标，排队中=序号徽标，
   * 等待审批=琥珀感叹号徽标，失败=红色警告图标；每个符号都有可读名称。
   */
  function statusSymbol(item: LocalSessionView): React.JSX.Element {
    const ariaLabel = statusAria(item);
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
            <span className="wb-status-symbol-queue" aria-hidden="true">{queuedPositions.get(item.id) ?? 1}</span>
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

  function handleDrawerKey(event: React.KeyboardEvent<HTMLElement>): void {
    if (!drawerOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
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
    role: drawerOpen ? 'dialog' : undefined,
    'aria-modal': drawerOpen ? true : undefined,
    'aria-label': lt('localWb4.action.sessions'),
    onKeyDown: drawerOpen ? handleDrawerKey : undefined,
  } as const;

  function renderRow(item: LocalSessionView): React.JSX.Element {
    const title = item.title || item.goal || t('localWb.session.untitled');
    const pending = item.status === 'waiting_approval';
    const isRenaming = renamingId === item.id;
    const confirming = confirmDeleteId === item.id;
    return (
      <li
        key={item.id}
        className={`wb-session-row${selectedId === item.id ? ' is-active' : ''}${item.deletedAt ? ' is-deleted' : ''}`}
        data-session-id={item.id}
      >
        {isRenaming ? (
          <form
            className="wb-rename-form"
            onSubmit={(e) => { e.preventDefault(); commitRename(); }}
          >
            <input
              autoFocus
              value={renameDraft}
              maxLength={120}
              aria-label={t('localWb.session.rename')}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setRenamingId(null); } }}
            />
          </form>
        ) : (
          <>
            <button
              type="button"
              className="wb-session-main"
              onClick={() => onSelect(item.id)}
              onDoubleClick={() => beginRename(item)}
            >
              {statusSymbol(item)}
              <span className="wb-session-title" title={title}>{title}</span>
              {pending ? <span className="wb-pending-badge">{lt('localWb4.rail.pending')}</span> : null}
              <span className="wb-session-time">{relativeTime(item.updatedAt)}</span>
            </button>

            <details className="wb-row-menu">
              <summary aria-label={lt('localWb4.rail.more')} title={lt('localWb4.rail.more')}>⋯</summary>
              <div className="wb-row-menu-list">
                {item.deletedAt ? (
                  <button type="button" onClick={() => onRestore(item.id)}>{tSession('localWb3.session.restore')}</button>
                ) : (
                  <>
                    <button type="button" onClick={() => beginRename(item)}>{tSession('localWb3.session.rename')}</button>
                    <button type="button" onClick={() => onExport(item.id)}>{tSession('localWb3.session.export')}</button>
                    <button
                      type="button"
                      className="is-danger"
                      disabled={busy}
                      onClick={() => onAskDelete(item.id)}
                    >{t('localWb.session.delete')}</button>
                  </>
                )}
              </div>
            </details>

            {confirming ? (
              <div className="wb-row-confirm" role="group" aria-label={t('localWb.session.confirmDelete')}>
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
          value={query}
          placeholder={tSession('localWb3.search.placeholder')}
          aria-label={tSession('localWb3.search.placeholder')}
          onChange={(e) => onQueryChange(e.target.value)}
        />
      </div>

      {listError ? (
        <div className="wb-alert is-error" role="alert">
          <span>{listError} {lt('localWb4.action.retryHint')}</span>
          {onRetry ? <button type="button" className="btn btn-xs btn-outline" onClick={onRetry}>{lt('localWb4.rail.retry')}</button> : null}
        </div>
      ) : null}
      {providerError ? <div className="wb-alert is-warn" role="status">{providerError} {lt('localWb4.action.retryHint')}</div> : null}

      <div className="wb-rail-list">
        {sessions.length === 0 ? (
          <div className="wb-rail-empty">
            <Icon name="spark" className="wb-rail-empty-icon" />
            <strong>{lt('localWb4.rail.emptyTitle')}</strong>
            <p>{lt('localWb4.rail.emptyBody')}</p>
            {emptyRail ? null : (
              <button type="button" className="btn btn-sm btn-primary" onClick={onNewSession}>{lt('localWb4.rail.emptyCta')}</button>
            )}
          </div>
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
