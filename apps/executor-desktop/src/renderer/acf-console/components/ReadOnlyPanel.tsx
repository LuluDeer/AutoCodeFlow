/** AcfConsole 只读区：执行器/项目列表与配置键查询。 */
import React, { useEffect, useRef, useState } from 'react';
import { Lock, Search, Send } from 'lucide-react';
import { applyConfigKeyPreset, COMMON_CONFIG_KEYS, executorStatusToken, isExecutorFocused } from '../view-model';
import type { ExecutorView, ProjectView } from '../types';
import { TAB_SWITCH_EVENT, normalizeTabSwitchDetail } from '../../tab-switch';
import { tConn } from '../../local-agent/texts-connect';
import { tGate } from '../texts-gate';
import { Button, Card, Input, NativeSelect, cn } from '../../ui';
import { EmptyState, ErrorBar, SectionCard, StatusBadge, shortId, t } from './shared';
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
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <SectionCard
          title={t('acfConsole.executor.title')}
          loading={sectionLoading.executors}
          error={sectionErrors.executors}
          onRefresh={onRefreshExecutors}
          flush={executors.length > 0}
        >
          {executors.length === 0 ? (
            <EmptyState text={tGate('executor.emptyHint')} />
          ) : (
            <ul className="divide-y divide-border-subtle">
              {executors.map((item) => {
                const focused = isExecutorFocused(item, focus?.key);
                return (
                  <li
                    className={cn(
                      'flex items-center justify-between gap-3 px-5 py-3.5 transition-colors hover:bg-subtle/35',
                      focused && 'bg-accent-soft/40 ring-1 ring-inset ring-focus-ring/40',
                    )}
                    key={item.id}
                    ref={(el) => { rowRefs.current[item.id] = el; }}
                    data-testid={`acfc-executor-row-${item.id}`}
                    data-focused={focused ? 'true' : undefined}
                    data-address={item.address || undefined}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-semibold text-fg-primary tabular-nums">
                          {item.name || shortId(item.id)}
                        </span>
                        <StatusBadge
                          token={executorStatusToken(item.status)}
                          label={t(`acfConsole.status.${executorStatusToken(item.status)}`)}
                        />
                      </div>
                      <div className="truncate font-mono text-xs text-fg-muted tabular-nums">
                        {item.address ? `${t('acfConsole.label.address')}: ${item.address}` : shortId(item.id)}
                      </div>
                    </div>
                    {admin ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="shrink-0"
                        data-testid={`acfc-executor-assign-${item.id}`}
                        onClick={() => onAssignExecutor(item)}
                      >
                        <Send className="size-3" />
                        <span>{tConn('connection.action.assign')}</span>
                      </Button>
                    ) : (
                      <span className="shrink-0 text-xs text-fg-muted" data-testid="acfc-gate-executor-assign">
                        {tGate('gate.adminRequired')}
                      </span>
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
          flush={projects.length > 0}
        >
          {projects.length === 0 ? (
            <EmptyState text={t('acfConsole.project.empty')} />
          ) : (
            <ul className="divide-y divide-border-subtle">
              {projects.map((item) => (
                <li className="px-5 py-3.5 space-y-0.5 hover:bg-subtle/35 transition-colors" key={item.id}>
                  <div className="text-sm font-semibold text-fg-primary tabular-nums">
                    {item.name || shortId(item.id)}
                  </div>
                  <div className="text-xs text-fg-muted tabular-nums">
                    {item.description || shortId(item.id)}
                    {item.updatedAt ? ` · ${item.updatedAt}` : ''}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>

      {/* System Config Read-Only Query */}
      <Card className="overflow-hidden" aria-busy={configBusy}>
        <div className="border-b border-border-subtle bg-surface/50 px-5 py-3.5">
          <h3 className="text-sm font-semibold text-fg-primary tracking-tight">
            {t('acfConsole.config.title')}
          </h3>
          <p className="mt-0.5 text-xs text-fg-muted leading-relaxed">
            {t('acfConsole.config.desc')}
          </p>
        </div>

        <div className="p-5 space-y-3">
          {!admin ? (
            <div
              className="flex items-center gap-2 rounded-lg border border-border-subtle bg-subtle/50 px-3.5 py-2.5 text-xs text-fg-secondary"
              role="status"
              data-testid="acfc-gate-config"
            >
              <Lock className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
              <span>
                <strong className="font-semibold text-fg-primary">{tGate('gate.adminRequired')}</strong> · {tGate('gate.config')}
              </span>
            </div>
          ) : (
            <>
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(e) => { e.preventDefault(); onSubmitConfig(); }}
              >
                <label className="text-xs text-fg-muted shrink-0" htmlFor="acfc-config-key-preset">
                  {tGate('config.preset')}
                </label>
                <NativeSelect
                  id="acfc-config-key-preset"
                  selectSize="sm"
                  className="w-auto min-w-[160px]"
                  data-testid="acfc-config-key-preset"
                  value={COMMON_CONFIG_KEYS.includes(configKey) ? configKey : ''}
                  onChange={(e) => onConfigKeyChange(applyConfigKeyPreset(configKey, e.target.value))}
                  disabled={configBusy}
                >
                  <option value="">{tGate('config.presetHint')}</option>
                  {COMMON_CONFIG_KEYS.map((key) => <option key={key} value={key}>{key}</option>)}
                </NativeSelect>
                <Input
                  inputSize="sm"
                  className="flex-1 min-w-[180px]"
                  data-testid="acfc-config-key-input"
                  value={configKey}
                  placeholder={t('acfConsole.config.keyPlaceholder')}
                  onChange={(e) => onConfigKeyChange(e.target.value)}
                  disabled={configBusy}
                />
                <Button
                  type="submit"
                  variant="secondary"
                  size="sm"
                  data-testid="acfc-config-query"
                  disabled={configBusy || !configKey.trim()}
                  loading={configBusy}
                >
                  {!configBusy && <Search className="size-3.5" />}
                  <span>{configBusy ? t('acfConsole.action.working') : t('acfConsole.config.query')}</span>
                </Button>
              </form>

              <ErrorBar message={configError} onRetry={onRetryConfig} />

              {configValue !== null ? (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-fg-muted">{t('acfConsole.config.result')}</h4>
                  <pre
                    tabIndex={0}
                    className="max-h-64 overflow-auto rounded-lg border border-border-subtle bg-subtle/60 p-3 font-mono text-xs leading-relaxed text-fg-primary"
                  >
                    {configValue}
                  </pre>
                </div>
              ) : (
                <EmptyState text={t('acfConsole.config.empty')} />
              )}
            </>
          )}
        </div>
      </Card>
    </div>
  );
}
