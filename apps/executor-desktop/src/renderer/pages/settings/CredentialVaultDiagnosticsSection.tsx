/**
 * R81-V2 · 设置页「凭据保险库诊断」只读卡片。
 *
 * 消费 preload 窄桥的只读通道（status / list / sinks / useStatus），
 * 展示概览、凭据引用、目标壁，以及按 useId 查询到的使用状态与原因
 * （uncertain / blocked 会显示原因）。**不提供任何交付、取出明文或写入动作。**
 * 桥缺失 / 通道不全 → 渲染「不可用」降级文案，不抛错、不伪造数据。
 */
import React, { useCallback, useState } from 'react';
import { AlertCircle, RefreshCw, ShieldCheck } from 'lucide-react';
import { Badge, Button, Spinner } from '../../ui';
import type { RendererLocale } from '../../i18n';
import { SettingsGroup } from './SettingsPrimitives';
import { createCredentialVaultTexts } from './credential-vault-texts';
import {
  formatVaultTimestamp,
  loadVaultDiagnostics,
  lookupVaultUse,
  resolveVaultBridge,
  vaultUseNeedsAttention,
  vaultUseReason,
  vaultUseReasonTextKey,
  vaultUseStateTextKey,
  vaultUseStateTone,
  type VaultCredentialView,
  type VaultSinkView,
  type VaultStatusView,
  type VaultUseView,
} from './credential-vault-model';

const STAT_CLASS = 'rounded-lg border border-border-subtle bg-subtle/30 px-3 py-2';
const STAT_LABEL_CLASS = 'text-ui-xs text-fg-muted';
const STAT_VALUE_CLASS = 'mt-0.5 font-mono text-ui-md font-semibold tabular-nums text-fg-primary';

export default function CredentialVaultDiagnosticsSection({ locale }: { locale: RendererLocale }) {
  const t = createCredentialVaultTexts(locale);
  const bridge = resolveVaultBridge();

  const [overview, setOverview] = useState<VaultStatusView | null>(null);
  const [credentials, setCredentials] = useState<VaultCredentialView[] | null>(null);
  const [sinks, setSinks] = useState<VaultSinkView[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [useIdInput, setUseIdInput] = useState('');
  const [lookupResult, setLookupResult] = useState<VaultUseView | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    if (!bridge) return;
    setLoading(true);
    setError(null);
    const result = await loadVaultDiagnostics(bridge);
    setLoading(false);
    if (!result.ok) {
      setError(result.code);
      return;
    }
    setOverview(result.snapshot.overview);
    setCredentials(result.snapshot.credentials);
    setSinks(result.snapshot.sinks);
  }, [bridge]);

  const runLookup = useCallback(async (): Promise<void> => {
    if (!bridge) return;
    setLookupLoading(true);
    setLookupError(null);
    setLookupResult(null);
    const result = await lookupVaultUse(bridge, useIdInput);
    setLookupLoading(false);
    if (!result.ok) {
      setLookupError(result.code);
      return;
    }
    setLookupResult(result.use);
  }, [bridge, useIdInput]);

  if (!bridge) {
    return (
      <SettingsGroup
        title={t('settings.credentialVault.title')}
        description={t('settings.credentialVault.description')}
        testId="settings-credential-vault"
      >
        <div
          data-testid="vault-diagnostics-unavailable"
          className="flex items-start gap-2 px-4 py-3.5 text-ui-xs text-fg-muted"
        >
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <div className="font-medium text-fg-secondary">{t('settings.credentialVault.unavailableTitle')}</div>
            <p className="mt-0.5 leading-relaxed">{t('settings.credentialVault.unavailableDesc')}</p>
          </div>
        </div>
      </SettingsGroup>
    );
  }

  const reason = lookupResult ? vaultUseReason(lookupResult) : null;
  const reasonKey = reason ? vaultUseReasonTextKey(reason.kind) : null;

  return (
    <SettingsGroup
      title={t('settings.credentialVault.title')}
      description={t('settings.credentialVault.description')}
      testId="settings-credential-vault"
      actions={(
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-testid="vault-refresh"
          aria-label={t('settings.credentialVault.refresh')}
          title={t('settings.credentialVault.refresh')}
          disabled={loading}
          onClick={() => load()}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
          {t('settings.credentialVault.refresh')}
        </Button>
      )}
    >
      {loading && !overview && (
        <div className="flex items-center px-4 py-4" data-testid="vault-loading">
          <Spinner size="sm" label={t('settings.credentialVault.loading')} />
        </div>
      )}

      {error && (
        <div
          role="alert"
          data-testid="vault-error"
          className="flex flex-wrap items-center gap-2 px-4 py-3 text-ui-xs text-danger"
        >
          <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{t('settings.credentialVault.loadFailed', error)}</span>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            data-testid="vault-retry"
            onClick={() => load()}
          >
            {t('settings.credentialVault.retry')}
          </Button>
        </div>
      )}

      {overview && (
        <div className="space-y-3 px-4 py-3.5">
          <div
            data-testid="vault-overview"
            aria-label={t('settings.credentialVault.overviewAria')}
            className="grid gap-2 sm:grid-cols-4"
          >
            <div className={STAT_CLASS}>
              <div className={STAT_LABEL_CLASS}>{t('settings.credentialVault.statCredentials')}</div>
              <div className={STAT_VALUE_CLASS} data-testid="vault-stat-credentials">{overview.credentials}</div>
            </div>
            <div className={STAT_CLASS}>
              <div className={STAT_LABEL_CLASS}>{t('settings.credentialVault.statActiveUses')}</div>
              <div className={STAT_VALUE_CLASS} data-testid="vault-stat-active-uses">{overview.activeUses}</div>
            </div>
            <div className={STAT_CLASS}>
              <div className={STAT_LABEL_CLASS}>{t('settings.credentialVault.statEpoch')}</div>
              <div className={STAT_VALUE_CLASS} data-testid="vault-stat-epoch">{overview.epoch}</div>
            </div>
            <div className={STAT_CLASS}>
              <div className={STAT_LABEL_CLASS}>{t('settings.credentialVault.statSinks')}</div>
              <div className={STAT_VALUE_CLASS} data-testid="vault-stat-sinks">{overview.sinks}</div>
            </div>
          </div>

          <div>
            <div className="text-ui-xs font-medium text-fg-secondary">
              {t('settings.credentialVault.credentialsTitle')}
            </div>
            {credentials && credentials.length === 0 && (
              <p data-testid="vault-credentials-empty" className="mt-1 text-ui-xs text-fg-muted">
                {t('settings.credentialVault.credentialsEmpty')}
              </p>
            )}
            {credentials && credentials.length > 0 && (
              <ul
                data-testid="vault-credentials"
                aria-label={t('settings.credentialVault.credentialsAria')}
                className="mt-1.5 space-y-1"
              >
                {credentials.map((item) => (
                  <li
                    key={item.ref}
                    data-testid="vault-credential-row"
                    data-ref={item.ref}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-subtle/30 px-3 py-1.5"
                  >
                    <span className="min-w-0 font-mono text-ui-xs text-fg-primary">{item.ref}</span>
                    <span className="min-w-0 text-ui-xs text-fg-muted">
                      {item.label ?? ''}
                      {item.updatedAt !== null && (
                        <span className="ml-2 tabular-nums">
                          {t('settings.credentialVault.credentialUpdatedAt', formatVaultTimestamp(item.updatedAt))}
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <div className="text-ui-xs font-medium text-fg-secondary">
              {t('settings.credentialVault.sinksTitle')}
            </div>
            {sinks && sinks.length === 0 && (
              <p data-testid="vault-sinks-empty" className="mt-1 text-ui-xs text-fg-muted">
                {t('settings.credentialVault.sinksEmpty')}
              </p>
            )}
            {sinks && sinks.length > 0 && (
              <ul
                data-testid="vault-sinks"
                aria-label={t('settings.credentialVault.sinksAria')}
                className="mt-1.5 space-y-1"
              >
                {sinks.map((sink) => (
                  <li
                    key={sink.id}
                    data-testid="vault-sink-row"
                    data-sink-id={sink.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-subtle/30 px-3 py-1.5"
                  >
                    <span className="min-w-0 font-mono text-ui-xs text-fg-primary">{sink.id}</span>
                    <span className="min-w-0 text-ui-xs text-fg-muted">{sink.label || sink.origin}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      <div className="space-y-2 px-4 py-3.5">
        <div className="text-ui-xs font-medium text-fg-secondary">
          {t('settings.credentialVault.lookupTitle')}
        </div>
        <p className="text-ui-xs text-fg-muted">{t('settings.credentialVault.lookupHint')}</p>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="vault-use-id-input">{t('settings.credentialVault.lookupLabel')}</label>
          <input
            id="vault-use-id-input"
            data-testid="vault-use-id-input"
            type="text"
            value={useIdInput}
            placeholder={t('settings.credentialVault.lookupPlaceholder')}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setUseIdInput(event.target.value)}
            className="min-w-0 flex-1 rounded-lg border border-border-default/80 bg-surface px-2.5 py-1.5 font-mono text-ui-xs text-fg-primary"
          />
          <Button
            type="button"
            variant="secondary"
            size="xs"
            data-testid="vault-use-lookup"
            disabled={lookupLoading}
            onClick={() => runLookup()}
          >
            <ShieldCheck className="size-3.5" aria-hidden="true" />
            {lookupLoading ? t('settings.credentialVault.lookupLoading') : t('settings.credentialVault.lookupAction')}
          </Button>
        </div>

        {lookupError && (
          <div
            role="alert"
            data-testid="vault-use-lookup-error"
            className="flex flex-wrap items-center gap-2 text-ui-xs text-danger"
          >
            <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              {lookupError === 'invalid_use_id'
                ? t('settings.credentialVault.lookupInvalid')
                : t('settings.credentialVault.lookupFailed', lookupError)}
            </span>
          </div>
        )}

        {!lookupResult && !lookupError && (
          <p data-testid="vault-use-lookup-empty" className="text-ui-xs text-fg-muted">
            {t('settings.credentialVault.lookupEmpty')}
          </p>
        )}

        {lookupResult && (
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
        )}
      </div>
    </SettingsGroup>
  );
}
