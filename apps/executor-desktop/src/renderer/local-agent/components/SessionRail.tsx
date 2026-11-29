/** ALLOW: 工作区记忆与按项目分组会话集中在侧栏，SessionRail 函数体 346 行；拆分属独立重构任务。 */
/**
 * 左侧会话 rail：新建会话表单 + 会话列表（含删除确认）。
 * 从 LocalWorkbench.tsx 原样拆出，DOM/CSS/i18n 行为不变；状态与回调全部显式 props。
 */
import React, { useState } from 'react';
import Icon from '../../components/Icon';
import { filterSessionsByQuery, type LocalSessionView } from '../api';
import { formatClock, groupSessionsByProject, providerLabel, workspaceBasename } from '../view-model';
import type { LocalProviderView } from '../types';
import { t, StatusChip } from './shared';
import { lt } from '../texts';
import { tSession } from '../texts-session';
import { tRevert } from '../texts-revert';
import { tWs } from '../texts-workspace';
import { RELAY_MODEL_ID } from '../types';

/**
 * 分叉父子标识只从 title 读取：renderer 的 LocalSession/LocalSessionView 没有 parentId，
 * 不自行加类型字段。service 的 forkSession 用「分支自 <原标题>」作新会话标题。
 */
export function forkLabelOf(title: string | undefined): string | null {
  const text = typeof title === 'string' ? title.trim() : '';
  const match = text.match(/^分支自\s*(.+)$/);
  return match ? match[1].trim().slice(0, 80) : null;
}

import type { FirstRunGuide } from './SessionTimeline';

export interface SessionRailProps {
  bridgeOk: boolean;
  sessions: LocalSessionView[];
  /** 首屏无会话：搜索/导出全部/显示已删除收起，只留新建这一条主行动。 */
  firstRun: boolean;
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
  /** 最近工作区绝对路径（可选，lead 接线）；下拉只展示 basename，切换走 onUseRecent。 */
  recentWorkspaces?: string[];
  onUseRecent?: (path: string) => void;
  /** ONE-LINE-START：四步引导收敛为输入框下方一行；旧调用方不传时全部视为已完成。 */
  guide?: FirstRunGuide;
  createHint?: string | null;
  onGuideAction?: (step: 1 | 2 | 3 | 4) => void;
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
  firstRun,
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
  recentWorkspaces = [],
  onUseRecent = () => undefined,
  guide = { providerDone: true, workspaceDone: true, execDone: true, goalDone: true },
  createHint = null,
  onGuideAction = () => undefined,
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
  /**
   * 紧凑新建表单：已有会话后默认收起为「目标 + 新建」一行，把高度还给会话列表
   * （ UX 走查 2026-11-29：常驻全量表单占 ~450px，两条会话就看不到第二条）。
   * formOpen=null 表示「跟随 firstRun」：首个会话创建后 firstRun 翻 false 即
   * 自动收起；用户点「选项」后落显式布尔，不再被自动逻辑覆盖。无可用模型时
   * 强制展开，避免提交禁用却看不到原因。锚点 #localwb-guide-goal /
   * .localwb-new-submit 常驻（紧凑态只隐藏字段，不卸载控件）。
   */
  const [formOpen, setFormOpen] = useState<boolean | null>(null);
  const expanded = (formOpen ?? firstRun) || (models.length === 0 && !relayReady);
  /** 项目分组折叠：key 为 projectKey；默认全展开，点组头切换。 */
  const [collapsedProjects, setCollapsedProjects] = useState<ReadonlySet<string>>(() => new Set());
  const visibleSessions = filterSessionsByQuery(sessions, query)
    .filter((item) => showDeleted || !item.deletedAt);
  const projectGroups = groupSessionsByProject(visibleSessions);
  function toggleProject(key: string): void {
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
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
  return (
    <aside className="localwb-rail" data-testid="wb-rail" aria-label={t('localWb.rail.title')}>
      <h2 className="localwb-rail-title">{t('localWb.rail.title')}</h2>
      <form
        className={`localwb-new${expanded ? '' : ' is-compact'}`}
        onSubmit={(e) => { e.preventDefault(); onCreate(); }}
      >
        {firstRun ? (
          <div
            className="localwb-inline-guide"
            data-testid="first-run-inline-guide"
            aria-label={tSession('localWb3.guide.inlineTitle')}
          >
            {([1, 2, 3, 4] as const).map((step) => {
              const done = step === 1 ? guide.providerDone : step === 2 ? guide.workspaceDone
                : step === 3 ? guide.execDone : guide.goalDone;
              const labelKey = step === 1 ? 'localWb3.guide.step1' : step === 2 ? 'localWb3.guide.step2'
                : step === 3 ? 'localWb3.guide.step3' : 'localWb3.guide.step4';
              const actionKey = step === 1 ? 'localWb3.guide.goConfig' : step === 2 ? 'localWb3.guide.pick'
                : step === 3 ? 'localWb3.guide.execAutoShort' : 'localWb3.guide.goActionGoal';
              return (
                <button
                  key={step} type="button" data-step={step} data-done={done ? 'true' : 'false'}
                  className="localwb-guide-step" disabled={done}
                  onClick={() => onGuideAction(step)}
                >
                  {done ? '✓' : '○'} {tSession(labelKey)} · {tSession(actionKey)}
                </button>
              );
            })}
          </div>
        ) : null}
        <label className="localwb-field localwb-field-goal">
          <span>{t('localWb.new.goal')}</span>
          <textarea
            id="localwb-guide-goal"
            value={goal}
            rows={expanded ? 3 : 1}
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
        {recentWorkspaces.length > 0 ? (
          <label className="localwb-field" data-testid="wb-recent-workspaces">
            <span>{tWs('ws.recent.label')}</span>
            <select
              value=""
              disabled={busy}
              aria-label={tWs('ws.recent.label')}
              onChange={(e) => {
                const target = e.target.value;
                if (target) onUseRecent(target);
              }}
            >
              <option value="">{tWs('ws.recent.placeholder')}</option>
              {recentWorkspaces.map((item) => (
                <option key={item} value={item} title={item}>{workspaceBasename(item)}</option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="localwb-field">
          <span>{t('localWb.new.model')}</span>
          <select value={model} aria-label={t('localWb.new.model')} onChange={(e) => onModelChange(e.target.value)} disabled={models.length === 0 && !relayReady}>
            {models.length === 0 && !relayReady ? <option value="">{t('localWb.new.noModel')}</option> : null}
            {relayReady ? <option value={RELAY_MODEL_ID}>{lt('localWb2.model.relay')}</option> : null}
            {models.map((item) => (
              <option key={item.id} value={item.id}>{providerLabel(item)} · {item.model}</option>
            ))}
          </select>
        </label>
        {relayHint ? <p className="localwb-alert is-error" role="alert">{relayHint}</p> : null}
        {execOff ? (
          <div className="localwb-alert is-warn localwb-alert-stack" role="status">
            <span>{lt('localWb2.exec.offHint')}</span>
            <button type="button" className="btn btn-sm btn-outline" onClick={onEnableExec} disabled={busy}>
              {lt('localWb2.exec.enableStandard')}
            </button>
          </div>
        ) : null}
        {firstRun ? (
          <p role="status" data-testid="create-exec-auto" style={{ fontSize: 11, margin: '4px 0', color: 'var(--text3)' }}>
            {tSession('localWb3.guide.execAuto')}
          </p>
        ) : null}
        {firstRun && createHint ? (
          <p className="localwb-alert is-warn" role="status" data-testid="create-missing-hint" style={{ fontSize: 11, margin: '4px 0' }}>
            {createHint}
          </p>
        ) : null}
        <div className="localwb-new-actions">
          <button
            type="submit"
            className="btn btn-primary localwb-new-submit"
            disabled={busy || !goal.trim() || !workspace.trim() || !model || (model !== RELAY_MODEL_ID && !models.some((p) => p.id === model))}
          >
            <Icon name="bot" className="icon-xs" /> {t('localWb.new.submit')}
          </button>
          {!firstRun ? (
            <button
              type="button"
              className="btn btn-sm btn-outline localwb-new-toggle"
              aria-expanded={expanded}
              onClick={() => setFormOpen(!expanded)}
            >
              {tSession(expanded ? 'localWb3.new.collapse' : 'localWb3.new.options')}
            </button>
          ) : null}
        </div>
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

      {/* 首屏只留新建；高级会话管理控件在已有会话后才出现，避免诊断块压过主行动。 */}
      {firstRun ? null : (
        <div className="localwb-session-tools" data-testid="rail-session-tools">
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
      )}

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
          projectGroups.map((group) => {
            const isCollapsed = collapsedProjects.has(group.key);
            return (
              <section
                key={group.key}
                className="localwb-project-group"
                data-testid="wb-project-group"
                data-project-key={group.key}
              >
                <button
                  type="button"
                  className="localwb-project-head"
                  data-testid="wb-project-head"
                  aria-expanded={!isCollapsed}
                  aria-label={`${group.label} ${tWs('ws.group.count', group.sessions.length)}`}
                  onClick={() => toggleProject(group.key)}
                >
                  <span aria-hidden="true" className="localwb-project-caret">{isCollapsed ? '▸' : '▾'}</span>
                  <strong className="localwb-project-name">{group.label}</strong>
                  <span className="localwb-project-count">{tWs('ws.group.count', group.sessions.length)}</span>
                </button>
                {isCollapsed ? null : group.sessions.map((item) => {
            const isActive = item.id === selectedId;
            const isDeleted = Boolean(item.deletedAt);
            const forkLabel = forkLabelOf(item.title);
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
                      {forkLabel ? (
                        <span
                          className="localwb-session-fork"
                          data-testid="session-fork-badge"
                          title={tRevert('rewind.fork.from', forkLabel)}
                        >{tRevert('rewind.fork.badge')}</span>
                      ) : null}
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
                })}
              </section>
            );
          })
        )}
      </div>
    </aside>
  );
}
