/** AcfConsole SOP 草稿区：按档位发布、预填指派与逐行重试。 */
import React from 'react';
import { normalizeSopBump, sopStatusToken } from '../view-model';
import type { SopBump } from '../view-model';
import type { SopDraftView } from '../types';
import { tGate } from '../texts-gate';
import { ErrorBar, SectionCard, StatusBadge, shortId, t } from './shared';

export interface SopAssignInput {
  version: string;
  executorId: string;
  executorAddress: string;
}

export interface SopPublishInput {
  bump: SopBump;
  changelog: string;
}

export interface SopPanelProps {
  /** 发布/指派端点 ADMIN-only；false 时只显示门禁说明，不渲染任何会 403 的按钮。 */
  admin: boolean;
  items: SopDraftView[];
  loading: boolean;
  error: string | null;
  rowBusy: string | null;
  rowErrors: Record<string, string | null>;
  assignInputs: Record<string, SopAssignInput>;
  publishInputs: Record<string, SopPublishInput>;
  /** 执行器行「指派到此 SOP」预填：列表尚未加载时也给新行一个默认 id/address。 */
  prefillExecutor?: { id: string; address: string } | null;
  onRefresh: () => void;
  onPublish: (item: SopDraftView) => void;
  onAssign: (item: SopDraftView) => void;
  onAssignInputChange: (id: string, field: keyof SopAssignInput, value: string) => void;
  onPublishInputChange: (id: string, field: keyof SopPublishInput, value: string) => void;
  onRetryRow: (key: string) => void;
}

export default function SopPanel({
  admin,
  items,
  loading,
  error,
  rowBusy,
  rowErrors,
  assignInputs,
  publishInputs,
  prefillExecutor,
  onRefresh,
  onPublish,
  onAssign,
  onAssignInputChange,
  onPublishInputChange,
  onRetryRow,
}: SopPanelProps): React.JSX.Element {
  return (
    <SectionCard
      title={t('acfConsole.sop.title')}
      desc={t('acfConsole.sop.desc')}
      loading={loading}
      error={error}
      onRefresh={onRefresh}
      refreshHidden={!admin}
    >
      {!admin ? (
        <p className="acfc-hint" role="status" data-testid="acfc-gate-sop">
          <strong>{tGate('gate.adminRequired')}</strong> · {tGate('gate.sop')}
        </p>
      ) : items.length === 0 ? (
        <p className="acfc-empty" role="status">{t('acfConsole.sop.empty')}</p>
      ) : (
        <ul className="acfc-list">
          {items.map((item) => {
            const input = assignInputs[item.id] ?? {
              version: item.currentVersion,
              executorId: prefillExecutor?.id ?? '',
              executorAddress: prefillExecutor?.address ?? '',
            };
            const publish = publishInputs[item.id] ?? { bump: 'patch' as SopBump, changelog: '' };
            const bump = normalizeSopBump(publish.bump);
            const changelogReady = publish.changelog.trim() !== '';
            const assignReady = Boolean(input.version.trim() && input.executorId.trim() && input.executorAddress.trim());
            const publishKey = `sop:publish:${item.id}`;
            const assignKey = `sop:assign:${item.id}`;
            return (
              <li className="acfc-row" key={item.id}>
                <div className="acfc-row-main">
                  <div className="acfc-row-title">
                    <strong>{item.title || t('acfConsole.sop.untitled')}</strong>
                    <StatusBadge
                      token={sopStatusToken(item.status)}
                      label={t(`acfConsole.status.${sopStatusToken(item.status)}`)}
                    />
                  </div>
                  <div className="acfc-meta">
                    {shortId(item.id)}
                    {item.currentVersion ? ` · ${t('acfConsole.sop.version')} ${item.currentVersion}` : ''}
                    {item.updatedAt ? ` · ${t('acfConsole.label.updated')} ${item.updatedAt}` : ''}
                  </div>
                </div>
                <div className="acfc-row-actions acfc-row-actions-wrap">
                  <select
                    className="acfc-input"
                    aria-label={tGate('sop.bump')}
                    data-testid={`acfc-sop-bump-${item.id}`}
                    value={bump}
                    onChange={(e) => onPublishInputChange(item.id, 'bump', e.target.value)}
                    disabled={Boolean(rowBusy)}
                  >
                    <option value="patch">{tGate('sop.bump.patch')}</option>
                    <option value="minor">{tGate('sop.bump.minor')}</option>
                    <option value="major">{tGate('sop.bump.major')}</option>
                  </select>
                  <input
                    className="acfc-input"
                    value={publish.changelog}
                    placeholder={tGate('sop.changelogPlaceholder')}
                    aria-label={tGate('sop.changelog')}
                    data-testid={`acfc-sop-changelog-${item.id}`}
                    onChange={(e) => onPublishInputChange(item.id, 'changelog', e.target.value)}
                    disabled={Boolean(rowBusy)}
                  />
                  <button
                    type="button"
                    className="acfc-btn acfc-btn-primary"
                    data-testid={`acfc-sop-publish-${item.id}`}
                    disabled={Boolean(rowBusy) || !changelogReady}
                    onClick={() => onPublish(item)}
                  >
                    {rowBusy === publishKey ? t('acfConsole.action.working') : t('acfConsole.action.publish')}
                  </button>
                  <span className="acfc-hint" data-testid={`acfc-sop-assignee-${item.id}`}>
                    {tGate('sop.assignee')}: {input.executorAddress || '—'}
                  </span>
                  <input
                    className="acfc-input"
                    value={input.version}
                    placeholder={t('acfConsole.sop.version')}
                    aria-label={t('acfConsole.sop.version')}
                    data-testid={`acfc-sop-version-${item.id}`}
                    data-prefilled={input.version === item.currentVersion ? 'true' : undefined}
                    onChange={(e) => onAssignInputChange(item.id, 'version', e.target.value)}
                    disabled={Boolean(rowBusy)}
                  />
                  <input
                    className="acfc-input"
                    value={input.executorId}
                    placeholder={t('acfConsole.sop.executorIdPlaceholder')}
                    aria-label={t('acfConsole.sop.executorId')}
                    data-testid={`acfc-sop-executor-id-${item.id}`}
                    data-prefilled={input.executorId ? 'true' : undefined}
                    onChange={(e) => onAssignInputChange(item.id, 'executorId', e.target.value)}
                    disabled={Boolean(rowBusy)}
                  />
                  <button
                    type="button"
                    className="acfc-btn"
                    data-testid={`acfc-sop-assign-${item.id}`}
                    disabled={Boolean(rowBusy) || !assignReady}
                    onClick={() => onAssign(item)}
                  >
                    {rowBusy === assignKey ? t('acfConsole.action.working') : t('acfConsole.action.assign')}
                  </button>
                </div>
                {changelogReady ? null : (
                  <p className="acfc-hint" data-testid={`acfc-sop-changelog-required-${item.id}`}>{tGate('sop.changelogRequired')}</p>
                )}
                <p className="acfc-hint">
                  {assignReady ? tGate('sop.assignReady') : tGate('sop.assignNeedExecutor')}
                </p>
                <ErrorBar message={rowErrors[publishKey] ?? null} onRetry={() => onRetryRow(publishKey)} />
                <ErrorBar message={rowErrors[assignKey] ?? null} onRetry={() => onRetryRow(assignKey)} />
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
}
