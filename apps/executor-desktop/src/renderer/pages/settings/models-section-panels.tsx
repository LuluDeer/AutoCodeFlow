import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  Cloud,
  Eye,
  EyeOff,
  KeyRound,
  Laptop,
  Plus,
  Power,
  Radar,
  RefreshCw,
  SlidersHorizontal,
  Zap,
} from 'lucide-react';
import { Badge, Button, Input, NativeSelect, Spinner, StatusDot, Textarea, cn } from '../../ui';
import { apiKeyPlaceholder, probeFailureText } from '../config/local-model-form';
import type { ProviderApiFormat } from '../../local-agent/types';
import { isLocalEndpoint } from './provider-presets';
import type { ModelsSectionController } from './models-section-state';

type Controller = ModelsSectionController;

export function ProviderNav({
  t,
  mode,
  selectedKey,
  loadError,
  loading,
  navGroups,
  onSelect,
  onRetry,
}: {
  t: Controller['t'];
  mode: Controller['mode'];
  selectedKey: Controller['selectedKey'];
  loadError: Controller['loadError'];
  loading: Controller['loading'];
  navGroups: Controller['navGroups'];
  onSelect: Controller['selectProvider'];
  onRetry: () => void;
}) {
  return (
    <aside className="flex min-h-0 min-w-0 flex-col border-b border-border-subtle bg-subtle/35 @min-[760px]/providers:overflow-y-auto @min-[760px]/providers:border-r @min-[760px]/providers:border-b-0 @min-[760px]/providers:p-3">
      {loadError && (
        <div role="alert" className="max-h-32 overflow-y-auto rounded-lg border border-danger/25 bg-danger-soft/60 p-2 text-ui-xs text-danger">
          <p>{loadError}</p>
          <Button type="button" variant="ghost" size="xs" className="mt-1" onClick={onRetry}>
            {t('ui.retry')}
          </Button>
        </div>
      )}

      {navGroups.length === 0 && !loading ? (
        <div className="hidden px-2 py-4 text-ui-xs text-fg-muted @min-[760px]/providers:block">
          {t('cfg.localModel.empty')}
        </div>
      ) : (
        <div className="flex gap-1 overflow-x-auto p-2 @min-[760px]/providers:flex-col @min-[760px]/providers:gap-4 @min-[760px]/providers:overflow-visible @min-[760px]/providers:p-0">
          {navGroups.map((group) => (
            <div key={group.id} className="flex shrink-0 gap-1 @min-[760px]/providers:flex-col">
              <div className="hidden px-2 pb-1 text-ui-xs font-semibold text-fg-muted @min-[760px]/providers:block">
                {group.label}
              </div>
              {group.items.map((provider) => {
                const isSelected = mode === 'edit' && selectedKey === provider.id;
                const local = isLocalEndpoint(provider.baseUrlMasked);
                const KindIcon = local ? Laptop : Cloud;
                const modelCount = provider.models?.length ?? (provider.model ? 1 : 0);
                return (
                  <button
                    key={provider.id}
                    type="button"
                    title={`${provider.label} · ${provider.model || provider.id}`}
                    aria-label={provider.label}
                    aria-current={isSelected ? 'true' : undefined}
                    data-testid={`config-provider-${provider.id}`}
                    onClick={() => onSelect(provider)}
                    className={cn(
                      'relative flex h-9 max-w-56 shrink-0 items-center gap-2 rounded-lg px-3 text-left transition-colors cursor-pointer select-none',
                      '@min-[760px]/providers:h-12 @min-[760px]/providers:w-full @min-[760px]/providers:max-w-none @min-[760px]/providers:px-2',
                      isSelected
                        ? 'bg-surface text-fg-primary shadow-xs ring-1 ring-border-default/80'
                        : 'text-fg-secondary hover:bg-menu-hover hover:text-fg-primary',
                    )}
                  >
                    <KindIcon
                      className={cn('size-4 shrink-0', isSelected ? 'text-fg-primary' : 'text-fg-muted')}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 @min-[760px]/providers:flex-1">
                      <div className="truncate text-ui-sm font-medium text-fg-primary">{provider.label}</div>
                      <div className="hidden items-center gap-1 text-ui-xs text-fg-muted @min-[760px]/providers:flex">
                        <span className="truncate font-mono">{provider.model || provider.id}</span>
                        {modelCount > 1 && <span className="shrink-0">· {modelCount}</span>}
                      </div>
                    </div>
                    <StatusDot
                      tone={provider.enabled ? 'success' : 'neutral'}
                      className="size-1.5 shrink-0"
                    />
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </aside>
  );
}

export function ProbePanel({
  t,
  locale,
  bridgeReady,
  probeText,
  capabilityText,
  probing,
  saving,
  hasProbed,
  candidateCount,
  chatCandidates,
  vectorCandidates,
  probeFailures,
  hasProbeBridge,
  hasProviders,
  onRescan,
  onCancel,
  onUseCandidate,
  onManualAdd,
}: {
  t: Controller['t'];
  locale: Controller['locale'];
  bridgeReady: Controller['bridgeReady'];
  probeText: Controller['probeText'];
  capabilityText: Controller['capabilityText'];
  probing: Controller['probing'];
  saving: Controller['saving'];
  hasProbed: Controller['hasProbed'];
  candidateCount: number;
  chatCandidates: Controller['chatCandidates'];
  vectorCandidates: Controller['vectorCandidates'];
  probeFailures: Controller['probeFailures'];
  hasProbeBridge: Controller['hasProbeBridge'];
  hasProviders: boolean;
  onRescan: () => void;
  onCancel: Controller['returnToSelectedProvider'];
  onUseCandidate: Controller['useCandidate'];
  onManualAdd: Controller['openTemplatePicker'];
}) {
  return (
    <div className="flex flex-1 flex-col space-y-5" data-testid="models-probe-panel">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle pb-4">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border-subtle bg-subtle/60 text-fg-primary">
            <Radar className={cn('size-4', probing && 'animate-spin')} aria-hidden="true" />
          </span>
          <div>
            <h3 className="text-ui-base font-semibold text-fg-primary">{t('settings.models.probeTitle')}</h3>
            <p className="mt-0.5 text-ui-xs text-fg-muted">{t('settings.models.probeDesc')}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="secondary" size="xs" disabled={saving || probing} loading={probing} onClick={onRescan}>
            {!probing && <RefreshCw className="size-3.5" aria-hidden="true" />}
            {t('settings.models.probeRescan')}
          </Button>
          {hasProviders && (
            <Button type="button" variant="ghost" size="xs" onClick={onCancel}>
              {t('cfg.localModel.cancel')}
            </Button>
          )}
        </div>
      </div>

      {probing ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-center">
          <div className="flex size-12 items-center justify-center rounded-2xl border border-border-subtle bg-subtle/60">
            <Spinner size="md" label={t('settings.models.probeScanning')} />
          </div>
          <p className="text-ui-sm font-medium text-fg-primary">{t('settings.models.probeScanning')}</p>
          <p className="text-ui-xs text-fg-muted">Ollama (127.0.0.1:11434) · LM Studio (127.0.0.1:1234)</p>
        </div>
      ) : (
        <div className="flex flex-1 flex-col space-y-4">
          {chatCandidates.length > 0 && (
            <div className="space-y-2.5">
              <div className="text-ui-xs font-semibold uppercase tracking-[0.06em] text-fg-subtle">
                {t('settings.models.probeCandidates')} ({chatCandidates.length})
              </div>
              <div className="grid gap-2.5 @min-[640px]/editor:grid-cols-2">
                {chatCandidates.map((candidate) => (
                  <div
                    key={`${candidate.id}:${candidate.model}`}
                    data-testid={`config-probe-candidate-${candidate.id}`}
                    className="flex items-center justify-between gap-3 rounded-xl border border-border-subtle bg-subtle/25 px-3.5 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-mono text-ui-xs font-semibold text-fg-primary">{candidate.model}</span>
                        <Badge tone="neutral" size="sm">{probeText.source[candidate.source]}</Badge>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-ui-xs text-fg-muted">{candidate.baseUrl}</div>
                    </div>
                    <Button
                      type="button"
                      variant="primary"
                      size="xs"
                      data-testid={`config-probe-use-${candidate.id}`}
                      disabled={saving || probing || !bridgeReady}
                      onClick={() => void onUseCandidate(candidate)}
                    >
                      {probeText.use}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {vectorCandidates.length > 0 && (
            <details className="group rounded-xl border border-border-subtle bg-subtle/20 px-3.5 py-2.5" data-testid="config-probe-vector-models">
              <summary className="flex cursor-pointer list-none items-center gap-1.5 text-ui-xs text-fg-muted select-none">
                <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden="true" />
                <span className="tabular-nums">{capabilityText.vectorSummary(vectorCandidates.length)}</span>
              </summary>
              <div className="mt-2 divide-y divide-border-subtle border-t border-border-subtle pt-1">
                {vectorCandidates.map((candidate) => (
                  <div key={`${candidate.id}:${candidate.model}`} className="flex flex-wrap items-center gap-2 py-1.5 text-ui-xs">
                    <span className="font-mono font-medium text-fg-primary">{candidate.model}</span>
                    <Badge tone="neutral" size="sm">{probeText.source[candidate.source]}</Badge>
                    <span className="font-mono text-fg-muted">{candidate.baseUrl}</span>
                    <Badge tone="neutral" size="sm">{capabilityText.embeddingOnly}</Badge>
                  </div>
                ))}
              </div>
            </details>
          )}

          {probeFailures.length > 0 && (
            <div role="alert" className="space-y-1 rounded-xl border border-danger/25 bg-danger-soft/50 px-4 py-3 text-ui-xs text-danger">
              <div className="font-medium">{probeText.failTitle}</div>
              {probeFailures.map((failure, index) => (
                <div className="text-fg-secondary" key={`${failure.reason}:${index}`}>
                  {failure.reason === 'cors_or_network'
                    ? `${probeText.reason.cors_or_network}（${failure.baseUrl}）`
                    : probeFailureText(failure, locale)}
                </div>
              ))}
            </div>
          )}

          {!hasProbeBridge && probeFailures.some((failure) => failure.reason === 'cors_or_network') && (
            <div className="rounded-lg border border-border-subtle bg-subtle/30 px-3.5 py-2 text-ui-xs text-fg-muted">
              {probeText.corsFallback}
            </div>
          )}

          {hasProbed && chatCandidates.length === 0 && (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 py-12 text-center">
              <div className="flex size-11 items-center justify-center rounded-2xl border border-border-subtle bg-subtle/60 text-fg-muted">
                <Radar className="size-5" aria-hidden="true" />
              </div>
              <div className="space-y-1">
                <p className="text-ui-sm font-medium text-fg-primary">
                  {candidateCount > 0 ? capabilityText.noChat : t('settings.models.probeEmptyTitle')}
                </p>
                <p className="max-w-md text-ui-xs leading-relaxed text-fg-muted">{t('settings.models.probeEmptyHint')}</p>
              </div>
              <div className="mt-1 flex items-center gap-2">
                <Button type="button" variant="secondary" size="sm" onClick={onRescan}>
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  {t('settings.models.probeRescan')}
                </Button>
                <Button type="button" variant="primary" size="sm" onClick={onManualAdd}>
                  <Plus className="size-3.5" aria-hidden="true" />
                  {t('settings.models.probeManualAdd')}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ProviderFormHeader({
  t,
  isAddingMode,
  isLocal,
  draft,
  activeProvider,
  testing,
  saving,
  onBack,
  onTest,
}: {
  t: Controller['t'];
  isAddingMode: Controller['isAddingMode'];
  isLocal: Controller['isLocal'];
  draft: Controller['draft'];
  activeProvider: Controller['activeProvider'];
  testing: Controller['testing'];
  saving: Controller['saving'];
  onBack: Controller['openTemplatePicker'];
  onTest: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle pb-4">
      <div className="flex min-w-0 items-center gap-3">
        {isAddingMode ? (
          <Button type="button" variant="ghost" size="xs" onClick={onBack} aria-label={t('settings.models.backToTemplates')}>
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            {t('settings.models.backToTemplates')}
          </Button>
        ) : (
          <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border-subtle bg-subtle/60 text-fg-primary">
            {isLocal ? <Laptop className="size-4" aria-hidden="true" /> : <Cloud className="size-4" aria-hidden="true" />}
          </span>
        )}
        <div className="min-w-0">
          <h3 className="truncate text-ui-base font-semibold text-fg-primary">
            {isAddingMode ? (draft.label || t('cfg.localModel.addTitle')) : (draft.label || draft.id)}
          </h3>
          {activeProvider && !isAddingMode && (
            <p className="mt-0.5 font-mono text-ui-xs text-fg-muted">{activeProvider.id}</p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {activeProvider && !isAddingMode && (
          <>
            <Badge tone="neutral" size="sm">{isLocal ? t('settings.models.localBadge') : t('settings.models.remoteBadge')}</Badge>
            <Badge tone={activeProvider.apiKeyMasked ? 'info' : 'neutral'} size="sm">
              <KeyRound className="size-3" aria-hidden="true" />
              <span>{activeProvider.apiKeyMasked ? t('cfg.localModel.keySet') : t('cfg.localModel.keyNone')}</span>
            </Badge>
            <Badge tone={activeProvider.enabled ? 'success' : 'neutral'} size="sm">
              {activeProvider.enabled ? t('cfg.localModel.enabled') : t('cfg.localModel.disabled')}
            </Badge>
          </>
        )}
        <Button
          type="button"
          variant="secondary"
          size="xs"
          data-testid="provider-test-connection"
          disabled={testing || saving}
          loading={testing}
          onClick={onTest}
        >
          {!testing && <Zap className="size-3.5" aria-hidden="true" />}
          {testing ? t('settings.models.testing') : t('settings.models.testConnection')}
        </Button>
      </div>
    </div>
  );
}

export function TestResultBanner({
  t,
  testResult,
  onImport,
}: {
  t: Controller['t'];
  testResult: Controller['testResult'];
  onImport: Controller['importDiscoveredModels'];
}) {
  if (!testResult) return null;
  return (
    <div
      role="status"
      data-testid="provider-test-result"
      className={cn(
        'flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-ui-xs',
        testResult.ok
          ? 'border-success/25 bg-success-soft/60 text-fg-primary'
          : 'border-danger/25 bg-danger-soft/60 text-danger',
      )}
    >
      <div className="flex items-center gap-2">
        {testResult.ok ? (
          <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden="true" />
        ) : (
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
        )}
        <span>{testResult.message}</span>
        {testResult.latencyMs > 0 && (
          <span className="font-mono text-ui-xs text-fg-muted tabular-nums">· {testResult.latencyMs}ms</span>
        )}
      </div>
      {testResult.ok && testResult.models && testResult.models.length > 0 && (
        <Button
          type="button"
          variant="secondary"
          size="xs"
          onClick={() => onImport(testResult.models!)}
        >
          <Plus className="size-3" aria-hidden="true" />
          {t('settings.models.syncModels')} ({testResult.models.length})
        </Button>
      )}
    </div>
  );
}

export function PlaintextWarning({ plaintextWarn }: { plaintextWarn: Controller['plaintextWarn'] }) {
  return (
    <div role="note" className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-soft/60 px-3 py-2 text-ui-xs text-fg-primary">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
      <span><strong className="font-semibold">{plaintextWarn.tag}</strong>：{plaintextWarn.hint}</span>
    </div>
  );
}

export function ConnectionSection({
  t,
  draft,
  activeProvider,
  isAddingMode,
  keyMasked,
  showApiKey,
  showConnAdvanced,
  onPatchDraft,
  onToggleShowApiKey,
  onToggleAdvanced,
}: {
  t: Controller['t'];
  draft: Controller['draft'];
  activeProvider: Controller['activeProvider'];
  isAddingMode: Controller['isAddingMode'];
  keyMasked: Controller['keyMasked'];
  showApiKey: Controller['showApiKey'];
  showConnAdvanced: Controller['showConnAdvanced'];
  onPatchDraft: Controller['patchDraft'];
  onToggleShowApiKey: () => void;
  onToggleAdvanced: () => void;
}) {
  return (
    <section className="space-y-3" data-testid="provider-connection-section">
      <div className="text-ui-xs font-semibold uppercase tracking-[0.06em] text-fg-subtle">
        {t('settings.models.secConnection')}
      </div>
      <div className="grid gap-3.5 @min-[420px]/editor:grid-cols-2 @min-[640px]/editor:grid-cols-3">
        <label className="flex flex-col gap-1.5" data-cfgx-field="label">
          <span className="text-ui-xs font-medium text-fg-secondary">{t('cfg.localModel.fieldLabel')}</span>
          <Input
            value={draft.label}
            aria-label={t('cfg.localModel.fieldLabel')}
            placeholder="OpenAI / Anthropic"
            onChange={(event) => onPatchDraft('label', event.target.value)}
          />
        </label>

        <label className="flex flex-col gap-1.5" data-cfgx-field="apiFormat">
          <span className="text-ui-xs font-medium text-fg-secondary">{t('settings.models.apiFormatLabel')}</span>
          <NativeSelect
            aria-label={t('settings.models.apiFormatLabel')}
            value={draft.apiFormat}
            onChange={(event) => onPatchDraft('apiFormat', event.target.value as ProviderApiFormat)}
          >
            <option value="openai-completions">{t('settings.models.apiFormatCompletions')}</option>
            <option value="openai-responses">{t('settings.models.apiFormatResponses')}</option>
            <option value="anthropic-messages">{t('settings.models.apiFormatAnthropic')}</option>
          </NativeSelect>
        </label>

        <label className="col-span-full flex flex-col gap-1.5 @min-[640px]/editor:col-span-1" data-cfgx-field="apiKey">
          <span className="text-ui-xs font-medium text-fg-secondary">{t('cfg.localModel.fieldApiKey')}</span>
          <div className="flex items-center gap-1">
            <Input
              type={showApiKey ? 'text' : 'password'}
              value={draft.apiKey}
              aria-label={t('cfg.localModel.fieldApiKey')}
              className="min-w-0 flex-1 font-mono text-ui-xs"
              placeholder={t(apiKeyPlaceholder(keyMasked) === 'keep' ? 'cfg.localModel.apiKeyKeep' : 'cfg.localModel.apiKeyNew')}
              onChange={(event) => onPatchDraft('apiKey', event.target.value)}
            />
            <button
              type="button"
              onClick={onToggleShowApiKey}
              aria-label={showApiKey ? t('settings.conn.hideToken') : t('settings.conn.showToken')}
              className="inline-flex min-h-[var(--control-h-icon)] min-w-[var(--control-h-icon)] shrink-0 items-center justify-center rounded text-fg-muted hover:bg-subtle hover:text-fg-primary cursor-pointer"
            >
              {showApiKey ? <EyeOff className="size-3.5" aria-hidden="true" /> : <Eye className="size-3.5" aria-hidden="true" />}
            </button>
          </div>
        </label>
      </div>

      <label className="flex flex-col gap-1.5" data-cfgx-field="baseUrl">
        <span className="text-ui-xs font-medium text-fg-secondary">{t('cfg.localModel.fieldBaseUrl')}</span>
        <Input
          value={draft.baseUrl}
          aria-label={t('cfg.localModel.fieldBaseUrl')}
          placeholder="https://api.openai.com/v1"
          className="font-mono text-ui-xs"
          onChange={(event) => onPatchDraft('baseUrl', event.target.value)}
        />
        {activeProvider && !isAddingMode && activeProvider.baseUrlMasked && (
          <span className="font-mono text-ui-xs text-fg-muted">
            {t('settings.models.currentBaseUrl', activeProvider.baseUrlMasked)}
          </span>
        )}
      </label>

      <div className="rounded-lg border border-border-subtle">
        <button
          type="button"
          aria-expanded={showConnAdvanced}
          onClick={onToggleAdvanced}
          className="flex w-full items-center gap-2 px-3 py-2 text-left text-ui-xs font-medium text-fg-secondary transition-colors hover:bg-menu-hover cursor-pointer select-none"
        >
          <SlidersHorizontal className="size-3.5 text-fg-muted" aria-hidden="true" />
          <span>{t('settings.models.connAdvanced')}</span>
          <span className="font-normal text-fg-subtle">{t('settings.models.connAdvancedSummary')}</span>
          <ChevronRight className={cn('ml-auto size-3.5 text-fg-muted transition-transform', showConnAdvanced && 'rotate-90')} aria-hidden="true" />
        </button>
        {showConnAdvanced && (
          <div className="grid gap-3 border-t border-border-subtle p-3 @min-[480px]/editor:grid-cols-[160px_minmax(0,1fr)]">
            <label className="flex flex-col gap-1" data-cfgx-field="timeoutMs">
              <span className="text-ui-xs font-medium text-fg-secondary">{t('settings.models.timeoutLabel')}</span>
              <Input
                type="number"
                min={3000}
                max={600000}
                step={1000}
                value={draft.timeoutMs}
                aria-label={t('settings.models.timeoutLabel')}
                placeholder="60000"
                className="font-mono text-ui-xs"
                onChange={(event) => onPatchDraft('timeoutMs', event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1" data-cfgx-field="headers">
              <span className="text-ui-xs font-medium text-fg-secondary">{t('settings.models.headersLabel')}</span>
              <Textarea
                rows={2}
                value={draft.headersText}
                aria-label={t('settings.models.headersLabel')}
                placeholder={t('settings.models.headersPlaceholder')}
                className="font-mono text-ui-xs"
                onChange={(event) => onPatchDraft('headersText', event.target.value)}
              />
            </label>
          </div>
        )}
      </div>
    </section>
  );
}

export function FormFooter({
  t,
  activeProvider,
  isAddingMode,
  saving,
  bridgeReady,
  onRemove,
  onCancel,
}: {
  t: Controller['t'];
  activeProvider: Controller['activeProvider'];
  isAddingMode: Controller['isAddingMode'];
  saving: Controller['saving'];
  bridgeReady: Controller['bridgeReady'];
  onRemove: () => void;
  onCancel: Controller['returnToSelectedProvider'];
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border-default bg-surface px-4 py-3 @min-[900px]/providers:px-6">
      <div>
        {activeProvider && !isAddingMode && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-fg-muted hover:bg-danger-soft/60 hover:text-danger"
            disabled={saving || !activeProvider.enabled || !bridgeReady}
            onClick={onRemove}
          >
            <Power className="size-3.5" aria-hidden="true" />
            {t('cfg.localModel.remove')}
          </Button>
        )}
      </div>
      <div className="flex items-center gap-2">
        {isAddingMode && (
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
            {t('cfg.localModel.cancel')}
          </Button>
        )}
        <Button type="submit" variant="primary" size="sm" disabled={saving || !bridgeReady} loading={saving}>
          {saving ? t('cfg.localModel.saving') : t('cfg.localModel.save')}
        </Button>
      </div>
    </div>
  );
}
