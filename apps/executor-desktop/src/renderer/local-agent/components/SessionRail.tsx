/**
 * 左侧会话 rail：新建会话表单 + 会话列表（含删除确认）。
 * 从 LocalWorkbench.tsx 原样拆出，DOM/CSS/i18n 行为不变；状态与回调全部显式 props。
 */
import React, { useState } from 'react';
import Icon from '../../components/Icon';
import { filterSessionsByQuery, type LocalSessionView } from '../api';
import { formatClock, providerLabel, workspaceBasename } from '../view-model';
import type { LocalProviderView } from '../types';
import { t, StatusChip } from './shared';
import { lt } from '../texts';
import { tSession } from '../texts-session';
import { RELAY_MODEL_ID } from '../types';

export interface SessionRailProps {
  bridgeOk: boolean;
  sessions: LocalSessionView[];
  query: string;
  showDeleted: boolean;
  /** 当前是否显示已删除会话；已删除项不进默认列表。 */
  onQueryChange: (value: string) => void;
  onToggleShowDeleted: () => void;
  onRename: (id: string, title: string) => void;
  onRestore: (id: string) => void;
  onExport: (id: string) => void;
  onExportAll: () => void;
  selectedId: string | null;
  /** 由主页面用 enabledProviders(providers) 计算后传入。 */
  models: LocalProviderView[];
  goal: string;
  workspace: string;
  model: string;
  busy: boolean;
  listError: string | null;
  providerError: string | null;
  confirmDeleteId: string | null;
  /** 已连接中台时为 true；只在此情况下出现 relay 选项。 */
  relayReady: boolean;
  /** 选中 relay 但未连接时的提示（由 controller 计算）。 */
  relayHint: string | null;
  /** 当前权限档位禁止代码执行（缺省/非法/minimal）；只提示，不阻断新建。 */
  execOff: boolean;
  /** 一键把权限档位切到 standard 沙箱执行（controller 提供）。 */
  onEnableExec: () => void;
  onGoalChange: (value: string) => void;
  onModelChange: (value: string) => void;
  onCreate: () => void;
  onPick: () => void;
  onOpenConfig: () => void;
  onBootstrap: () => void;
  onSelect: (id: string) => void;
  onAskDelete: (id: string) => void;
  onCancelDelete: () => void;
  onRemove: (id: string) => void;
}

export default function SessionRail({
  bridgeOk,
  sessions,
  query,
  showDeleted,
  onQueryChange,
  onToggleShowDeleted,
  onRename,
  onRestore,
  onExport,
  onExportAll,
  selectedId,
  models,
  goal,
  workspace,
  model,
  busy,
  listError,
  providerError,
  confirmDeleteId,
  relayReady,
  relayHint,
  execOff,
  onEnableExec,
  onGoalChange,
  onModelChange,
  onCreate,
  onPick,
  onOpenConfig,
  onBootstrap,
  onSelect,
  onAskDelete,
  onCancelDelete,
  onRemove,
}: SessionRailProps): React.JSX.Element {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const visibleSessions = filterSessionsByQuery(sessions, query)
    .filter((item) => showDeleted || !item.deletedAt);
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
  return (
    <aside className="localwb-rail" aria-label={t('localWb.rail.title')}>
      <h2 className="localwb-rail-title">{t('localWb.rail.title')}</h2>
      <form
        className="localwb-new"
        onSubmit={(e) => { e.preventDefault(); onCreate(); }}
      >
        <label className="localwb-field">
          <span>{t('localWb.new.goal')}</span>
          <textarea
            value={goal}
            rows={3}
            placeholder={t('localWb.new.goalPlaceholder')}
            onChange={(e) => onGoalChange(e.target.value)}
          />
        </label>
        <label className="localwb-field">
          <span>{t('localWb.new.workspace')}</span>
          <span className="localwb-pick-row">
            <input
              value={workspace}
              readOnly
              placeholder={t('localWb.new.workspacePlaceholder')}
              title={workspace || undefined}
            />
            <button type="button" className="btn btn-sm btn-outline" onClick={onPick} disabled={busy}>
              {t('localWb.new.pick')}
            </button>
          </span>
        </label>
        <label className="localwb-field">
          <span>{t('localWb.new.model')}</span>
          <select value={model} onChange={(e) => onModelChange(e.target.value)} disabled={models.length === 0 && !relayReady}>
            {models.length === 0 && !relayReady ? <option value="">{t('localWb.new.noModel')}</option> : null}
            {relayReady ? <option value={RELAY_MODEL_ID}>{lt('localWb2.model.relay')}</option> : null}
            {models.map((item) => (
              <option key={item.id} value={item.id}>{providerLabel(item)} · {item.model}</option>
            ))}
          </select>
        </label>
        {relayHint ? <p className="localwb-alert is-error" role="alert">{relayHint}</p> : null}
        {execOff ? (
          <div
            className="localwb-alert is-warn"
            role="status"
            style={{ borderColor: 'var(--yellow-border)', background: 'var(--yellow-bg)', color: 'var(--yellow-text)' }}
          >
            <span>{lt('localWb2.exec.offHint')}</span>
            <button type="button" className="btn btn-sm btn-outline" onClick={onEnableExec} disabled={busy}>
              {lt('localWb2.exec.enableStandard')}
            </button>
          </div>
        ) : null}
        <button
          type="submit"
          className="btn btn-primary localwb-new-submit"
          disabled={busy || !goal.trim() || !workspace.trim() || !model || (model !== RELAY_MODEL_ID && !models.some((p) => p.id === model))}
        >
          <Icon name="bot" className="icon-xs" /> {t('localWb.new.submit')}
        </button>
      </form>

      {!bridgeOk ? null : models.length === 0 ? (
        <div className="localwb-empty is-guide" role="status">
          <p>{t('localWb.empty.noProvider')}</p>
          <button type="button" className="btn btn-sm btn-primary" onClick={onOpenConfig}>
            {t('localWb.empty.gotoConfig')}
          </button>
        </div>
      ) : null}
      {providerError ? (
        <div className="localwb-alert is-error" role="alert">
          <span>{providerError}</span>
          <button type="button" className="btn btn-sm btn-outline" onClick={onBootstrap}>
            {t('localWb.action.retry')}
          </button>
        </div>
      ) : null}

      <div className="localwb-session-tools">
        <input
          className="localwb-session-search"
          type="search"
          value={query}
          placeholder={tSession('localWb3.search.placeholder')}
          aria-label={tSession('localWb3.search.placeholder')}
          onChange={(e) => onQueryChange(e.target.value)}
        />
        <button
          type="button"
          className="btn btn-sm btn-outline"
          onClick={onExportAll}
          disabled={busy || sessions.length === 0}
        >
          {tSession('localWb3.session.exportAll')}
        </button>
        <button
          type="button"
          className="btn btn-sm btn-outline"
          aria-pressed={showDeleted}
          onClick={onToggleShowDeleted}
        >
          {tSession(showDeleted ? 'localWb3.session.hideDeleted' : 'localWb3.session.showDeleted')}
        </button>
      </div>

      <div className="localwb-session-list">
        {listError ? (
          <div className="localwb-alert is-error" role="alert">
            <span>{listError}</span>
            <button type="button" className="btn btn-sm btn-outline" onClick={onBootstrap}>
              {t('localWb.action.retry')}
            </button>
          </div>
        ) : visibleSessions.length === 0 ? (
          <div className="localwb-empty">
            {query.trim() ? tSession('localWb3.search.empty') : t('localWb.empty.noSessions')}
          </div>
        ) : (
          visibleSessions.map((item) => {
            const isActive = item.id === selectedId;
            const isDeleted = Boolean(item.deletedAt);
            return (
              <div
                key={item.id}
                className={`localwb-session-wrap${isActive ? ' is-active' : ''}`}
                style={isDeleted ? { opacity: 0.65 } : undefined}
              >
                {renamingId === item.id ? (
                  <div className="localwb-session-rename">
                    <input
                      autoFocus
                      aria-label={tSession('localWb3.session.rename')}
                      value={renameDraft}
                      maxLength={80}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') { e.preventDefault(); commitRename(); }
                        if (e.key === 'Escape') { e.preventDefault(); setRenamingId(null); }
                      }}
                      onBlur={commitRename}
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    className="localwb-session"
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => onSelect(item.id)}
                  >
                    <span className="localwb-session-top">
                      <strong
                        title={tSession('localWb3.session.renameHint')}
                        onDoubleClick={(e) => { e.preventDefault(); beginRename(item); }}
                      >{item.title || item.goal || t('localWb.session.untitled')}</strong>
                      {isDeleted ? (
                        <span className="localwb-status">{tSession('localWb3.session.deleted')}</span>
                      ) : null}
                      <time>{formatClock(item.updatedAt)}</time>
                    </span>
                    <span className="localwb-session-meta">
                      <StatusChip status={item.status} text={t(`localWb.status.${item.status}`)} />
                      <span className="localwb-session-model">{item.model}</span>
                    </span>
                    <span className="localwb-session-workspace">{workspaceBasename(item.workspaceRoot)}</span>
                  </button>
                )}
                {confirmDeleteId === item.id ? (
                  <div className="localwb-confirm">
                    <span>{isDeleted ? tSession('localWb3.session.confirmPurge') : t('localWb.session.confirmDelete')}</span>
                    <button type="button" className="btn btn-sm btn-danger" onClick={() => onRemove(item.id)} disabled={busy}>
                      {t('localWb.action.confirm')}
                    </button>
                    <button type="button" className="btn btn-sm btn-outline" onClick={onCancelDelete}>
                      {t('localWb.action.cancel')}
                    </button>
                  </div>
                ) : (
                  <div className="localwb-session-actions">
                    {!isDeleted ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-outline"
                        title={tSession('localWb3.session.rename')}
                        aria-label={tSession('localWb3.session.rename')}
                        onClick={() => beginRename(item)}
                      >
                        {tSession('localWb3.session.rename')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn-sm btn-outline"
                      title={tSession('localWb3.session.export')}
                      aria-label={tSession('localWb3.session.export')}
                      onClick={() => onExport(item.id)}
                    >
                      {tSession('localWb3.session.export')}
                    </button>
                    {isDeleted ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-outline"
                        title={tSession('localWb3.session.restore')}
                        aria-label={tSession('localWb3.session.restore')}
                        onClick={() => onRestore(item.id)}
                      >
                        {tSession('localWb3.session.restore')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="localwb-session-delete"
                      title={isDeleted ? tSession('localWb3.session.purge') : t('localWb.session.delete')}
                      aria-label={isDeleted ? tSession('localWb3.session.purge') : t('localWb.session.delete')}
                      onClick={() => onAskDelete(item.id)}
                    >
                      <Icon name="trash" className="icon-xs" />
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
