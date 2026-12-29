/**
 * R82-X1 · 凭据保险库「最近使用」只读列表。
 *
 * 从 CredentialVaultDiagnosticsSection 拆出的纯渲染函数（守函数体 300 行阈值；无 hooks，直接调用返回元素树）。
 * 只消费 credential-vault-model 归一后的使用投影：状态徽标、需关注标记、原因、
 * 总数 / 截断 / 关注汇总。不提供任何交付、写入或取出明文的动作。
 */
import React from 'react';
import { Badge } from '../../ui';
import type { Translate } from './types';
import {
  vaultUseNeedsAttention,
  vaultUseReason,
  vaultUseReasonTextKey,
  vaultUseStateTextKey,
  vaultUseStateTone,
  vaultUsesAttentionCount,
  type VaultUseView,
} from './credential-vault-model';

export interface CredentialVaultUseListProps {
  t: Translate;
  uses: VaultUseView[] | null;
  total: number | null;
  truncated: boolean;
  error: string | null;
  unavailable: boolean;
}

export function renderCredentialVaultUseList({
  t,
  uses,
  total,
  truncated,
  error,
  unavailable,
}: CredentialVaultUseListProps) {
  const attentionCount = uses ? vaultUsesAttentionCount(uses) : 0;
  return (
    <div data-testid="vault-uses-section">
      <div className="text-ui-xs font-medium text-fg-secondary">
        {t('settings.credentialVault.usesTitle')}
      </div>
      {unavailable && (
        <p data-testid="vault-uses-unavailable" className="mt-1 text-ui-xs text-fg-muted">
          {t('settings.credentialVault.usesUnavailable')}
        </p>
      )}
      {error && (
        <p role="alert" data-testid="vault-uses-error" className="mt-1 text-ui-xs text-danger">
          {t('settings.credentialVault.usesFailed', error)}
        </p>
      )}
      {uses && uses.length === 0 && (
        <p data-testid="vault-uses-empty" className="mt-1 text-ui-xs text-fg-muted">
          {t('settings.credentialVault.usesEmpty')}
        </p>
      )}
      {uses && uses.length > 0 && (
        <>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-ui-xs text-fg-muted">
            <span data-testid="vault-uses-total">
              {t('settings.credentialVault.usesTotal', total ?? uses.length)}
            </span>
            {truncated && (
              <span data-testid="vault-uses-truncated">
                {t('settings.credentialVault.usesTruncated', uses.length, total ?? uses.length)}
              </span>
            )}
            {attentionCount > 0 && (
              <span data-testid="vault-uses-attention-summary" className="text-warning">
                {t('settings.credentialVault.usesAttentionSummary', attentionCount)}
              </span>
            )}
          </div>
          <ul
            data-testid="vault-uses"
            aria-label={t('settings.credentialVault.usesAria')}
            className="mt-1.5 space-y-1"
          >
            {uses.map((use) => {
              const useReason = vaultUseReason(use);
              const useReasonKey = vaultUseReasonTextKey(useReason.kind);
              return (
                <li
                  key={use.useId}
                  data-testid="vault-use-row"
                  data-use-id={use.useId}
                  data-state={use.state}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-subtle/30 px-3 py-1.5"
                >
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Badge tone={vaultUseStateTone(use.state)} size="sm">
                      {t(vaultUseStateTextKey(use.state))}
                    </Badge>
                    {vaultUseNeedsAttention(use.state) && (
                      <Badge tone="warning" size="sm" data-testid="vault-use-row-attention">
                        {t('settings.credentialVault.attention')}
                      </Badge>
                    )}
                    <code className="min-w-0 font-mono text-ui-xs text-fg-primary">{use.useId}</code>
                  </span>
                  <span className="min-w-0 text-ui-xs text-fg-muted">
                    {use.credentialRef}
                    {useReasonKey && (
                      <span data-testid="vault-use-row-reason" className="ml-2 text-warning">
                        {useReason.detail
                          ? t(useReasonKey, useReason.detail)
                          : t('settings.credentialVault.reasonNoDetail')}
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
