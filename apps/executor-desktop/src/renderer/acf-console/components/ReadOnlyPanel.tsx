/** AcfConsole 只读区：执行器/项目列表与配置键查询。 */
import React from 'react';
import { executorStatusToken } from '../view-model';
import type { ExecutorView, ProjectView } from '../types';
import { ErrorBar, SectionCard, StatusBadge, shortId, t } from './shared';
import type { AcfSectionKey } from './shared';

export interface ReadOnlyPanelProps {
  executors: ExecutorView[];
  projects: ProjectView[];
  sectionLoading: Record<AcfSectionKey, boolean>;
  sectionErrors: Record<AcfSectionKey, string | null>;
  configKey: string;
  configValue: string | null;
  configBusy: boolean;
  configError: string | null;
  onRefreshExecutors: () => void;
  onRefreshProjects: () => void;
  onConfigKeyChange: (value: string) => void;
  onSubmitConfig: () => void;
  onRetryConfig?: () => void;
}

export default function ReadOnlyPanel({
  executors,
  projects,
  sectionLoading,
  sectionErrors,
  configKey,
  configValue,
  configBusy,
  configError,
  onRefreshExecutors,
  onRefreshProjects,
  onConfigKeyChange,
  onSubmitConfig,
  onRetryConfig,
}: ReadOnlyPanelProps): React.JSX.Element {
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
            {executors.map((item) => (
              <li className="acfc-row acfc-row-compact" key={item.id}>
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
              </li>
            ))}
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
        <form
          className="acfc-config-query"
          onSubmit={(e) => { e.preventDefault(); onSubmitConfig(); }}
        >
          <input
            className="acfc-input"
            value={configKey}
            placeholder={t('acfConsole.config.keyPlaceholder')}
            onChange={(e) => onConfigKeyChange(e.target.value)}
            disabled={configBusy}
          />
          <button
            type="submit"
            className="acfc-btn"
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
      </section>
    </div>
  );
}
