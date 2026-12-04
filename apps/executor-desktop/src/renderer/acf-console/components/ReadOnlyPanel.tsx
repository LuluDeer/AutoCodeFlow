/** AcfConsole 只读区：执行器/项目列表与配置键查询。 */
import React, { useEffect, useRef, useState } from 'react';
import { applyConfigKeyPreset, COMMON_CONFIG_KEYS, executorStatusToken, isExecutorFocused } from '../view-model';
import type { ExecutorView, ProjectView } from '../types';
import { TAB_SWITCH_EVENT, normalizeTabSwitchDetail } from '../../tab-switch';
import { tConn } from '../../local-agent/texts-connect';
import { tGate } from '../texts-gate';
import { ErrorBar, SectionCard, StatusBadge, shortId, t } from './shared';
import type { AcfSectionKey } from './shared';

export interface ReadOnlyPanelProps {
  /** 配置单键读面是 ADMIN-only；false 时隐藏查询表单与指派入口。 */
  admin: boolean;
  executors: ExecutorView[];
  projects: ProjectView[];
  sectionLoading: Record<AcfSectionKey, boolean>;
  sectionErrors: Record<AcfSectionKey, string | null>;
  configKey: string;
  configValue: string | null;
  configBusy: boolean;
  configError: string | null;
  onRefreshExecutors: () => void;
  /** 执行器行「指派到此 SOP」：把 id/address 预填进 SOP 指派表单。 */
  onAssignExecutor: (item: ExecutorView) => void;
  onRefreshProjects: () => void;
  onConfigKeyChange: (value: string) => void;
  onSubmitConfig: () => void;
  onRetryConfig?: () => void;
}

export default function ReadOnlyPanel({
  admin,
  executors,
  projects,
  sectionLoading,
  sectionErrors,
  configKey,
  configValue,
  configBusy,
  configError,
  onRefreshExecutors,
  onAssignExecutor,
  onRefreshProjects,
  onConfigKeyChange,
  onSubmitConfig,
  onRetryConfig,
}: ReadOnlyPanelProps): React.JSX.Element {
  // 工作台「定位到此设备」深链：走 tab-switch 白名单，不靠 DOM 查询猜元素。
  const [focus, setFocus] = useState<{ key: string; nonce: number } | null>(null);
  const rowRefs = useRef<Record<string, HTMLLIElement | null>>({});
  useEffect(() => {
    const onSwitch = (e: Event) => {
      const detail = normalizeTabSwitchDetail((e as CustomEvent).detail);
      if (detail?.tab === 'console' && detail.executorId) {
        setFocus({ key: detail.executorId, nonce: Date.now() });
      }
    };
    window.addEventListener(TAB_SWITCH_EVENT, onSwitch);
    return () => window.removeEventListener(TAB_SWITCH_EVENT, onSwitch);
  }, []);
  useEffect(() => {
    if (!focus) return;
    const row = executors.find((item) => isExecutorFocused(item, focus.key));
    const el = row ? rowRefs.current[row.id] : null;
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [focus, executors]);

  return (
    <div className="acfc-column">
      <SectionCard
        title={t('acfConsole.executor.title')}
        loading={sectionLoading.executors}
        error={sectionErrors.executors}
        onRefresh={onRefreshExecutors}
      >
        {executors.length === 0 ? (
          <p className="acfc-empty" role="status">{t('acfConsole.executor.empty')}</p>
        ) : (
          <ul className="acfc-list">
            {executors.map((item) => {
              const focused = isExecutorFocused(item, focus?.key);
              return (
              <li
                className={`acfc-row acfc-row-compact${focused ? ' is-focused' : ''}`}
                key={item.id}
                ref={(el) => { rowRefs.current[item.id] = el; }}
                data-testid={`acfc-executor-row-${item.id}`}
                data-focused={focused ? 'true' : undefined}
                data-address={item.address || undefined}
              >
                <div className="acfc-row-main">
                  <div className="acfc-row-title">
                    <strong>{item.name || shortId(item.id)}</strong>
                    <StatusBadge
                      token={executorStatusToken(item.status)}
                      label={t(`acfConsole.status.${executorStatusToken(item.status)}`)}
                    />
                  </div>
                  <div className="acfc-meta">
                    {item.address ? `${t('acfConsole.label.address')}: ${item.address}` : shortId(item.id)}
                  </div>
                </div>
                {admin ? (
                  <button
                    type="button"
                    className="acfc-btn acfc-btn-ghost"
                    data-testid={`acfc-executor-assign-${item.id}`}
                    onClick={() => onAssignExecutor(item)}
                  >
                    {tConn('connection.action.assign')}
                  </button>
                ) : (
                  <span className="acfc-hint" data-testid="acfc-gate-executor-assign">{tGate('gate.adminRequired')}</span>
                )}
              </li>
              );
            })}
          </ul>
        )}
      </SectionCard>

      <SectionCard
        title={t('acfConsole.project.title')}
        loading={sectionLoading.projects}
        error={sectionErrors.projects}
        onRefresh={onRefreshProjects}
      >
        {projects.length === 0 ? (
          <p className="acfc-empty" role="status">{t('acfConsole.project.empty')}</p>
        ) : (
          <ul className="acfc-list">
            {projects.map((item) => (
              <li className="acfc-row acfc-row-compact" key={item.id}>
                <div className="acfc-row-main">
                  <div className="acfc-row-title">
                    <strong>{item.name || shortId(item.id)}</strong>
                  </div>
                  <div className="acfc-meta">
                    {item.description || shortId(item.id)}
                    {item.updatedAt ? ` · ${item.updatedAt}` : ''}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <section className="acfc-card" aria-busy={configBusy}>
        <div className="acfc-card-head">
          <div>
            <h3>{t('acfConsole.config.title')}</h3>
            <p className="acfc-card-desc">{t('acfConsole.config.desc')}</p>
          </div>
        </div>
        {!admin ? (
          <p className="acfc-hint" role="status" data-testid="acfc-gate-config">
            <strong>{tGate('gate.adminRequired')}</strong> · {tGate('gate.config')}
          </p>
        ) : (
          <>
            <form
              className="acfc-config-query"
              onSubmit={(e) => { e.preventDefault(); onSubmitConfig(); }}
            >
              <label className="acfc-hint" htmlFor="acfc-config-key-preset">{tGate('config.preset')}</label>
              <select
                id="acfc-config-key-preset"
                className="acfc-input"
                data-testid="acfc-config-key-preset"
                value={COMMON_CONFIG_KEYS.includes(configKey) ? configKey : ''}
                onChange={(e) => onConfigKeyChange(applyConfigKeyPreset(configKey, e.target.value))}
                disabled={configBusy}
              >
                <option value="">{tGate('config.presetHint')}</option>
                {COMMON_CONFIG_KEYS.map((key) => <option key={key} value={key}>{key}</option>)}
              </select>
              <input
                className="acfc-input"
                data-testid="acfc-config-key-input"
                value={configKey}
                placeholder={t('acfConsole.config.keyPlaceholder')}
                onChange={(e) => onConfigKeyChange(e.target.value)}
                disabled={configBusy}
              />
              <button
                type="submit"
                className="acfc-btn"
                data-testid="acfc-config-query"
                disabled={configBusy || !configKey.trim()}
              >
                {configBusy ? t('acfConsole.action.working') : t('acfConsole.config.query')}
              </button>
            </form>
            <ErrorBar message={configError} onRetry={onRetryConfig} />
            {configValue !== null ? (
              <div className="acfc-config-result">
                <h4>{t('acfConsole.config.result')}</h4>
                <pre className="acfc-pre" tabIndex={0}>{configValue}</pre>
              </div>
            ) : (
              <p className="acfc-empty" role="status">{t('acfConsole.config.empty')}</p>
            )}
          </>
        )}
      </section>
    </div>
  );
}
