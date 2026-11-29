/**
 * 左侧会话 rail：新建会话表单 + 会话列表（含删除确认）。
 * 从 LocalWorkbench.tsx 原样拆出，DOM/CSS/i18n 行为不变；状态与回调全部显式 props。
 */
import React from 'react';
import Icon from '../../components/Icon';
import { formatClock, providerLabel, workspaceBasename } from '../view-model';
import type { LocalProviderView, LocalSessionSummary } from '../types';
import { t, StatusChip } from './shared';
import { lt } from '../texts';
import { RELAY_MODEL_ID } from '../types';

export interface SessionRailProps {
  bridgeOk: boolean;
  sessions: LocalSessionSummary[];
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

      <div className="localwb-session-list">
        {listError ? (
          <div className="localwb-alert is-error" role="alert">
            <span>{listError}</span>
            <button type="button" className="btn btn-sm btn-outline" onClick={onBootstrap}>
              {t('localWb.action.retry')}
            </button>
          </div>
        ) : sessions.length === 0 ? (
          <div className="localwb-empty">{t('localWb.empty.noSessions')}</div>
        ) : (
          sessions.map((item) => {
            const isActive = item.id === selectedId;
            return (
              <div key={item.id} className={`localwb-session-wrap${isActive ? ' is-active' : ''}`}>
                <button
                  type="button"
                  className="localwb-session"
                  aria-current={isActive ? 'true' : undefined}
                  onClick={() => onSelect(item.id)}
                >
                  <span className="localwb-session-top">
                    <strong>{item.title || item.goal || t('localWb.session.untitled')}</strong>
                    <time>{formatClock(item.updatedAt)}</time>
                  </span>
                  <span className="localwb-session-meta">
                    <StatusChip status={item.status} text={t(`localWb.status.${item.status}`)} />
                    <span className="localwb-session-model">{item.model}</span>
                  </span>
                  <span className="localwb-session-workspace">{workspaceBasename(item.workspaceRoot)}</span>
                </button>
                {confirmDeleteId === item.id ? (
                  <div className="localwb-confirm">
                    <span>{t('localWb.session.confirmDelete')}</span>
                    <button type="button" className="btn btn-sm btn-danger" onClick={() => onRemove(item.id)} disabled={busy}>
                      {t('localWb.action.confirm')}
                    </button>
                    <button type="button" className="btn btn-sm btn-outline" onClick={onCancelDelete}>
                      {t('localWb.action.cancel')}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="localwb-session-delete"
                    title={t('localWb.session.delete')}
                    aria-label={t('localWb.session.delete')}
                    onClick={() => onAskDelete(item.id)}
                  >
                    <Icon name="trash" className="icon-xs" />
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
