/** AcfConsole SOP 草稿区：发布、指派版本/执行器与逐行重试。 */
import React from 'react';
import { sopStatusToken } from '../view-model';
import type { SopDraftView } from '../types';
import { ErrorBar, SectionCard, StatusBadge, shortId, t } from './shared';

export interface SopAssignInput {
  version: string;
  executorId: string;
  executorAddress: string;
}

export interface SopPanelProps {
  items: SopDraftView[];
  loading: boolean;
  error: string | null;
  rowBusy: string | null;
  rowErrors: Record<string, string | null>;
  assignInputs: Record<string, SopAssignInput>;
  onRefresh: () => void;
  onPublish: (item: SopDraftView) => void;
  onAssign: (item: SopDraftView) => void;
  onAssignInputChange: (id: string, field: keyof SopAssignInput, value: string) => void;
  onRetryRow: (key: string) => void;
}

export default function SopPanel({
  items,
  loading,
  error,
  rowBusy,
  rowErrors,
  assignInputs,
  onRefresh,
  onPublish,
  onAssign,
  onAssignInputChange,
  onRetryRow,
}: SopPanelProps): React.JSX.Element {
  return (
    <SectionCard
      title={t('acfConsole.sop.title')}
      desc={t('acfConsole.sop.desc')}
      loading={loading}
      error={error}
      onRefresh={onRefresh}
    >
      {items.length === 0 ? (
        <p className="acfc-empty" role="status">{t('acfConsole.sop.empty')}</p>
      ) : (
        <ul className="acfc-list">
          {items.map((item) => {
            const input = assignInputs[item.id] ?? {
              version: item.currentVersion,
              executorId: '',
              executorAddress: '',
            };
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
                  <button
                    type="button"
                    className="acfc-btn acfc-btn-primary"
                    disabled={Boolean(rowBusy)}
                    onClick={() => onPublish(item)}
                  >
                    {rowBusy === publishKey ? t('acfConsole.action.working') : t('acfConsole.action.publish')}
                  </button>
                  <input
                    className="acfc-input"
                    value={input.version}
                    placeholder={t('acfConsole.sop.version')}
                    onChange={(e) => onAssignInputChange(item.id, 'version', e.target.value)}
                    disabled={Boolean(rowBusy)}
                  />
                  <input
                    className="acfc-input"
                    value={input.executorId}
                    placeholder={t('acfConsole.sop.executorIdPlaceholder')}
                    onChange={(e) => onAssignInputChange(item.id, 'executorId', e.target.value)}
                    disabled={Boolean(rowBusy)}
                  />
                  <input
                    className="acfc-input"
                    value={input.executorAddress}
                    placeholder={t('acfConsole.sop.executorAddressPlaceholder')}
                    onChange={(e) => onAssignInputChange(item.id, 'executorAddress', e.target.value)}
                    disabled={Boolean(rowBusy)}
                  />
                  <button
                    type="button"
                    className="acfc-btn"
                    disabled={Boolean(rowBusy)}
                    onClick={() => onAssign(item)}
                  >
                    {rowBusy === assignKey ? t('acfConsole.action.working') : t('acfConsole.action.assign')}
                  </button>
                </div>
                <p className="acfc-hint">{t('acfConsole.sop.publishHint')}</p>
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
