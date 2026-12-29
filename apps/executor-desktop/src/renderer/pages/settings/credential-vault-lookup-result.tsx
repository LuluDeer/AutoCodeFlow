/**
 * R82-X1 · 凭据保险库「按 useId 查询」结果只读块。
 *
 * 从 CredentialVaultDiagnosticsSection 拆出的纯渲染函数（守函数体 300 行阈值；
 * 无 hooks，直接调用返回元素树）。只回显状态、原因与时间，不触碰明文。
 */
import React from 'react';
import { Badge } from '../../ui';
import type { Translate } from './types';
import {
  formatVaultTimestamp,
  vaultUseNeedsAttention,
  vaultUseReason,
  vaultUseReasonTextKey,
  vaultUseStateTextKey,
  vaultUseStateTone,
  type VaultUseView,
} from './credential-vault-model';

export interface VaultUseLookupResultProps {
  t: Translate;
  lookupResult: VaultUseView;
}

export function renderVaultUseLookupResult({ t, lookupResult }: VaultUseLookupResultProps) {
  const reason = vaultUseReason(lookupResult);
  const reasonKey = vaultUseReasonTextKey(reason.kind);
  return (
          <div
            data-testid="vault-use-result"
            aria-label={t('settings.credentialVault.useResultAria')}
            className="space-y-2 rounded-lg border border-border-subtle bg-subtle/30 px-3 py-2.5"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={vaultUseStateTone(lookupResult.state)} size="sm" data-testid="vault-use-state">
                {t(vaultUseStateTextKey(lookupResult.state))}
              </Badge>
              {vaultUseNeedsAttention(lookupResult.state) && (
                <Badge tone="warning" size="sm" data-testid="vault-use-attention">
                  {t('settings.credentialVault.attention')}
                </Badge>
              )}
              <code className="min-w-0 font-mono text-ui-xs text-fg-muted">{lookupResult.useId}</code>
            </div>
            {reasonKey && (
              <p data-testid="vault-use-reason" className="text-ui-xs leading-relaxed text-warning">
                {reason && reason.detail
                  ? t(reasonKey, reason.detail)
                  : t('settings.credentialVault.reasonNoDetail')}
              </p>
            )}
            <dl data-testid="vault-use-details" className="grid gap-1 sm:grid-cols-2">
              <div className="flex items-center justify-between gap-2 text-ui-xs">
                <dt className="text-fg-muted">{t('settings.credentialVault.detailCredential')}</dt>
                <dd className="min-w-0 truncate font-mono text-fg-primary">{lookupResult.credentialRef || '—'}</dd>
              </div>
              <div className="flex items-center justify-between gap-2 text-ui-xs">
                <dt className="text-fg-muted">{t('settings.credentialVault.detailSink')}</dt>
                <dd className="min-w-0 truncate font-mono text-fg-primary">{lookupResult.sinkId || '—'}</dd>
              </div>
              <div className="flex items-center justify-between gap-2 text-ui-xs">
                <dt className="text-fg-muted">{t('settings.credentialVault.detailActor')}</dt>
                <dd className="min-w-0 truncate font-mono text-fg-primary">{lookupResult.actor || '—'}</dd>
              </div>
              <div className="flex items-center justify-between gap-2 text-ui-xs">
                <dt className="text-fg-muted">{t('settings.credentialVault.detailSession')}</dt>
                <dd className="min-w-0 truncate font-mono text-fg-primary">{lookupResult.sessionId || '—'}</dd>
              </div>
              <div className="flex items-center justify-between gap-2 text-ui-xs">
                <dt className="text-fg-muted">{t('settings.credentialVault.detailCreated')}</dt>
                <dd className="min-w-0 tabular-nums text-fg-primary">{formatVaultTimestamp(lookupResult.createdAt)}</dd>
              </div>
              <div className="flex items-center justify-between gap-2 text-ui-xs">
                <dt className="text-fg-muted">{t('settings.credentialVault.detailDelivered')}</dt>
                <dd className="min-w-0 tabular-nums text-fg-primary">{formatVaultTimestamp(lookupResult.deliveredAt)}</dd>
              </div>
              <div className="flex items-center justify-between gap-2 text-ui-xs">
                <dt className="text-fg-muted">{t('settings.credentialVault.detailSettled')}</dt>
                <dd className="min-w-0 tabular-nums text-fg-primary">{formatVaultTimestamp(lookupResult.settledAt)}</dd>
              </div>
              <div className="flex items-center justify-between gap-2 text-ui-xs">
                <dt className="text-fg-muted">{t('settings.credentialVault.detailOutcome')}</dt>
                <dd className="min-w-0 font-mono text-fg-primary">{lookupResult.outcome ?? '—'}</dd>
              </div>
            </dl>
          </div>
  );
}
