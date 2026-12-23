/** AcfConsole SOP 草稿区：按档位发布、预填指派与逐行重试。 */
import React from 'react';
import { Lock, Send, Upload } from 'lucide-react';
import { normalizeSopBump, sopStatusToken } from '../view-model';
import type { SopBump } from '../view-model';
import type { SopDraftView } from '../types';
import { tGate } from '../texts-gate';
import { Badge, Button, Input, NativeSelect } from '../../ui';
import { EmptyState, ErrorBar, SectionCard, StatusBadge, shortId, t } from './shared';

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
      flush={admin && items.length > 0}
    >
      {!admin ? (
        <div
          className="flex items-center gap-2 rounded-lg border border-border-subtle bg-subtle/50 px-3.5 py-2.5 text-xs text-fg-secondary"
          role="status"
          data-testid="acfc-gate-sop"
        >
          <Lock className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
          <span>
            <strong className="font-semibold text-fg-primary">{tGate('gate.adminRequired')}</strong> · {tGate('gate.sop')}
          </span>
        </div>
      ) : items.length === 0 ? (
        <EmptyState text={t('acfConsole.sop.empty')} />
      ) : (
        <ul className="divide-y divide-border-subtle">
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
              <li className="px-5 py-4 space-y-3.5" key={item.id}>
                {/* Header */}
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-semibold text-fg-primary">
                      {item.title || t('acfConsole.sop.untitled')}
                    </span>
                    <StatusBadge
                      token={sopStatusToken(item.status)}
                      label={t(`acfConsole.status.${sopStatusToken(item.status)}`)}
                    />
                  </div>
                  <div className="text-xs text-fg-muted tabular-nums">
                    <span className="font-mono">{shortId(item.id)}</span>
                    {item.currentVersion ? ` · ${t('acfConsole.sop.version')} ${item.currentVersion}` : ''}
                    {item.updatedAt ? ` · ${t('acfConsole.label.updated')} ${item.updatedAt}` : ''}
                  </div>
                </div>

                {/* Publish row */}
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <NativeSelect
                      selectSize="sm"
                      className="w-auto min-w-[100px]"
                      aria-label={tGate('sop.bump')}
                      data-testid={`acfc-sop-bump-${item.id}`}
                      value={bump}
                      onChange={(e) => onPublishInputChange(item.id, 'bump', e.target.value)}
                      disabled={Boolean(rowBusy)}
                    >
                      <option value="patch">{tGate('sop.bump.patch')}</option>
                      <option value="minor">{tGate('sop.bump.minor')}</option>
                      <option value="major">{tGate('sop.bump.major')}</option>
                    </NativeSelect>
                    <Input
                      inputSize="sm"
                      className="flex-1 min-w-[180px]"
                      value={publish.changelog}
                      placeholder={tGate('sop.changelogPlaceholder')}
                      aria-label={tGate('sop.changelog')}
                      data-testid={`acfc-sop-changelog-${item.id}`}
                      onChange={(e) => onPublishInputChange(item.id, 'changelog', e.target.value)}
                      disabled={Boolean(rowBusy)}
                    />
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      data-testid={`acfc-sop-publish-${item.id}`}
                      disabled={Boolean(rowBusy) || !changelogReady}
                      loading={rowBusy === publishKey}
                      onClick={() => onPublish(item)}
                    >
                      {rowBusy !== publishKey && <Upload className="size-3.5" />}
                      <span>{rowBusy === publishKey ? t('acfConsole.action.working') : t('acfConsole.action.publish')}</span>
                    </Button>
                  </div>
                  {!changelogReady && (
                    <p className="text-xs text-fg-subtle" data-testid={`acfc-sop-changelog-required-${item.id}`}>
                      {tGate('sop.changelogRequired')}
                    </p>
                  )}
                </div>

                {/* Assign row */}
                <div className="pt-2.5 border-t border-border-subtle/70 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="neutral" size="sm" data-testid={`acfc-sop-assignee-${item.id}`}>
                      {tGate('sop.assignee')}: {input.executorAddress || '—'}
                    </Badge>
                    <Input
                      inputSize="sm"
                      className="w-28"
                      value={input.version}
                      placeholder={t('acfConsole.sop.version')}
                      aria-label={t('acfConsole.sop.version')}
                      data-testid={`acfc-sop-version-${item.id}`}
                      data-prefilled={input.version === item.currentVersion ? 'true' : undefined}
                      onChange={(e) => onAssignInputChange(item.id, 'version', e.target.value)}
                      disabled={Boolean(rowBusy)}
                    />
                    <Input
                      inputSize="sm"
                      className="flex-1 min-w-[160px]"
                      value={input.executorId}
                      placeholder={t('acfConsole.sop.executorIdPlaceholder')}
                      aria-label={t('acfConsole.sop.executorId')}
                      data-testid={`acfc-sop-executor-id-${item.id}`}
                      data-prefilled={input.executorId ? 'true' : undefined}
                      onChange={(e) => onAssignInputChange(item.id, 'executorId', e.target.value)}
                      disabled={Boolean(rowBusy)}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-testid={`acfc-sop-assign-${item.id}`}
                      disabled={Boolean(rowBusy) || !assignReady}
                      loading={rowBusy === assignKey}
                      onClick={() => onAssign(item)}
                    >
                      {rowBusy !== assignKey && <Send className="size-3.5" />}
                      <span>{rowBusy === assignKey ? t('acfConsole.action.working') : t('acfConsole.action.assign')}</span>
                    </Button>
                  </div>
                  <p className="text-xs leading-relaxed text-fg-subtle">
                    {assignReady ? tGate('sop.assignReady') : tGate('executor.emptyHint')}
                  </p>
                </div>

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
