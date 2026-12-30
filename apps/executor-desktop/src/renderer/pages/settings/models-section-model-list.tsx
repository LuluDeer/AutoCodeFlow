import {
  Check,
  ChevronDown,
  Copy,
  Plus,
  SlidersHorizontal,
  Star,
  X,
} from 'lucide-react';
import { Badge, Button, Input, Switch, cn } from '../../ui';
import {
  BUILTIN_REASONING_VALUES,
  CONTEXT_WINDOW_PRESETS,
  REASONING_EFFORT_OPTIONS,
  formatTokenCount,
} from './provider-presets';
import {
  defaultModelDraft,
  formatReasoningLabel,
  type ModelDraft,
} from './models-section-draft';
import type { ModelsSectionController } from './models-section-state';
import { handleRadioGroupKeyDown } from './SettingsPrimitives';

type Controller = ModelsSectionController;

export function ProviderModelsSection({
  t,
  draft,
  expandedModel,
  newModelInput,
  copiedModelId,
  onNewModelChange,
  onAddModel,
  onPatchDraft,
  onSetExpandedModel,
  onCopyModelId,
  onRemoveModel,
  onPatchModelConfig,
}: {
  t: Controller['t'];
  draft: Controller['draft'];
  expandedModel: Controller['expandedModel'];
  newModelInput: Controller['newModelInput'];
  copiedModelId: Controller['copiedModelId'];
  onNewModelChange: Controller['setNewModelInput'];
  onAddModel: Controller['addModelToList'];
  onPatchDraft: Controller['patchDraft'];
  onSetExpandedModel: Controller['setExpandedModel'];
  onCopyModelId: Controller['copyModelId'];
  onRemoveModel: Controller['removeModelFromList'];
  onPatchModelConfig: Controller['patchModelConfig'];
}) {
  return (
    <section className="space-y-3 border-t border-border-subtle pt-4" data-testid="provider-models-section">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <div className="text-ui-xs font-semibold uppercase tracking-[0.06em] text-fg-subtle">
            {t('settings.models.modelsListLabel')} ({draft.models.length})
          </div>
          <p className="mt-0.5 text-ui-xs text-fg-muted">{t('settings.models.modelsListHint')}</p>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Input
          value={newModelInput}
          aria-label={t('settings.models.modelsListLabel')}
          placeholder={t('settings.models.modelsAddPlaceholder')}
          className="font-mono text-ui-xs"
          onChange={(event) => onNewModelChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              onAddModel();
            }
          }}
        />
        <Button type="button" variant="secondary" size="sm" disabled={!newModelInput.trim()} onClick={() => onAddModel()}>
          <Plus className="size-3.5" aria-hidden="true" />
          {t('settings.agent.addChip')}
        </Button>
      </div>

      {draft.models.length > 0 && (
        <div className="divide-y divide-border-subtle overflow-hidden rounded-xl border border-border-subtle bg-surface" data-testid="provider-models-list">
          {draft.models.map((m) => (
            <ModelRow
              key={m}
              modelId={m}
              cfg={draft.modelConfigs[m] ?? defaultModelDraft()}
              t={t}
              isPrimary={m === draft.model}
              isExpanded={expandedModel === m}
              copied={copiedModelId === m}
              canRemove={draft.models.length > 1}
              onSetPrimary={onPatchDraft}
              onToggleExpanded={onSetExpandedModel}
              onCopyModelId={onCopyModelId}
              onRemoveModel={onRemoveModel}
              onPatchModelConfig={onPatchModelConfig}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function ModelRow({
  modelId,
  cfg,
  t,
  isPrimary,
  isExpanded,
  copied,
  canRemove,
  onSetPrimary,
  onToggleExpanded,
  onCopyModelId,
  onRemoveModel,
  onPatchModelConfig,
}: {
  modelId: string;
  cfg: ModelDraft;
  t: Controller['t'];
  isPrimary: boolean;
  isExpanded: boolean;
  copied: boolean;
  canRemove: boolean;
  onSetPrimary: Controller['patchDraft'];
  onToggleExpanded: Controller['setExpandedModel'];
  onCopyModelId: Controller['copyModelId'];
  onRemoveModel: Controller['removeModelFromList'];
  onPatchModelConfig: Controller['patchModelConfig'];
}) {
  const cwNum = Number(cfg.contextWindow);
  const mtNum = Number(cfg.maxTokens);
  const tbNum = Number(cfg.thinkingBudget);
  const effortLabel = formatReasoningLabel(t, cfg.reasoningEffort);
  const isCustomEffort = Boolean(
    cfg.reasoningEffort && !BUILTIN_REASONING_VALUES.has(cfg.reasoningEffort),
  );

  return (
    <div data-testid={`provider-model-row-${modelId}`} className="transition-colors">
      <div
        className={cn(
          'flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5',
          isExpanded ? 'bg-subtle/45' : 'hover:bg-subtle/25',
        )}
      >
        <div className="flex min-w-0 flex-[1_1_18rem] flex-wrap items-center gap-2">
          <button
            type="button"
            title={isPrimary ? t('settings.models.defaultTag') : t('settings.models.setDefault')}
            aria-pressed={isPrimary}
            onClick={() => onSetPrimary('model', modelId)}
            className="inline-flex size-6 min-h-[var(--control-h-icon)] min-w-[var(--control-h-icon)] shrink-0 items-center justify-center rounded cursor-pointer hover:bg-subtle"
          >
            <Star
              className={cn('size-3.5', isPrimary ? 'fill-warning text-warning' : 'text-fg-subtle')}
              aria-hidden="true"
            />
          </button>
          <span className="min-w-0 font-mono text-ui-xs font-semibold text-fg-primary">{modelId}</span>
          {isPrimary && (
            <Badge tone="info" size="sm">{t('settings.models.defaultTag')}</Badge>
          )}

          <div className="flex flex-wrap items-center gap-1 text-ui-xs">
            {Number.isFinite(cwNum) && cwNum > 0 && (
              <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-fg-secondary">
                {formatTokenCount(cwNum)}
              </span>
            )}
            {Number.isFinite(mtNum) && mtNum > 0 && (
              <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-fg-muted">
                {t('settings.models.outTokens')} {formatTokenCount(mtNum)}
              </span>
            )}
            {effortLabel && (
              <span className="rounded border border-border-subtle bg-surface px-1.5 py-0.5 text-fg-secondary">
                {effortLabel}
                {Number.isFinite(tbNum) && tbNum > 0 ? ` · ${formatTokenCount(tbNum)}` : ''}
              </span>
            )}
            {cfg.supportsVision && (
              <span className="rounded bg-subtle/80 px-1.5 py-0.5 text-fg-muted">{t('settings.models.capVision')}</span>
            )}
            {cfg.supportsTools && (
              <span className="rounded bg-subtle/80 px-1.5 py-0.5 text-fg-muted">{t('settings.models.capTools')}</span>
            )}
            {cfg.supportsJsonSchema && (
              <span className="rounded bg-subtle/80 px-1.5 py-0.5 font-mono text-fg-muted">JSON</span>
            )}
            {cfg.supportsWebSearch && (
              <span className="rounded bg-subtle/80 px-1.5 py-0.5 text-fg-muted">{t('settings.models.capWebSearch')}</span>
            )}
          </div>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant={isExpanded ? 'secondary' : 'ghost'}
            size="xs"
            data-testid={`provider-model-config-${modelId}`}
            aria-expanded={isExpanded}
            onClick={() => onToggleExpanded(isExpanded ? null : modelId)}
          >
            <SlidersHorizontal className="size-3" aria-hidden="true" />
            <span>{isExpanded ? t('settings.models.collapseModel') : t('settings.models.configureModel')}</span>
            <ChevronDown
              className={cn('size-3 transition-transform', isExpanded && 'rotate-180')}
              aria-hidden="true"
            />
          </Button>
          <button
            type="button"
            title={copied ? t('settings.models.copied') : t('settings.models.copyModel')}
            onClick={() => onCopyModelId(modelId)}
            className="inline-flex min-h-[var(--control-h-icon)] min-w-[var(--control-h-icon)] items-center justify-center rounded text-fg-muted hover:bg-subtle hover:text-fg-primary cursor-pointer"
          >
            {copied ? <Check className="size-3.5 text-success" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
          </button>
          {canRemove && (
            <button
              type="button"
              aria-label={t('settings.agent.removeChip', modelId)}
              onClick={() => onRemoveModel(modelId)}
              className="inline-flex min-h-[var(--control-h-icon)] min-w-[var(--control-h-icon)] items-center justify-center rounded text-fg-muted hover:bg-danger-soft/60 hover:text-danger cursor-pointer"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {isExpanded && (
        <ModelConfigEditor
          modelId={modelId}
          cfg={cfg}
          t={t}
          isCustomEffort={isCustomEffort}
          onPatchModelConfig={onPatchModelConfig}
        />
      )}
    </div>
  );
}

function ModelConfigEditor({
  modelId,
  cfg,
  t,
  isCustomEffort,
  onPatchModelConfig,
}: {
  modelId: string;
  cfg: ModelDraft;
  t: Controller['t'];
  isCustomEffort: boolean;
  onPatchModelConfig: Controller['patchModelConfig'];
}) {
  return (
    <div
      data-testid={`provider-model-editor-${modelId}`}
      className="space-y-4 border-t border-border-subtle bg-subtle/20 px-4 py-4"
    >
      <div className="grid items-end gap-3.5 @min-[360px]/editor:grid-cols-2 @min-[720px]/editor:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)_minmax(0,0.8fr)]">
        <div className="col-span-full flex flex-col gap-1.5 @min-[720px]/editor:col-span-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-ui-xs font-medium text-fg-secondary">{t('settings.models.contextWindowLabel')}</span>
            <div className="flex flex-wrap items-center gap-1">
              {CONTEXT_WINDOW_PRESETS.map((preset) => {
                const selected = Number(cfg.contextWindow) === preset.value;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onPatchModelConfig(modelId, 'contextWindow', String(preset.value))}
                    className={cn(
                      'min-h-[var(--control-h-xs)] min-w-[24px] rounded px-1.5 py-0.5 font-mono text-ui-xs transition-colors cursor-pointer',
                      selected
                        ? 'bg-accent text-accent-fg'
                        : 'bg-subtle text-fg-muted hover:text-fg-primary',
                    )}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>
          <Input
            type="number"
            min={1024}
            max={4000000}
            step={1}
            value={cfg.contextWindow}
            aria-label={`${modelId} ${t('settings.models.contextWindowLabel')}`}
            placeholder="131072"
            className="font-mono text-ui-xs"
            onChange={(event) => onPatchModelConfig(modelId, 'contextWindow', event.target.value)}
          />
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="flex min-h-[var(--control-h-xs)] items-center text-ui-xs font-medium text-fg-secondary">{t('settings.models.maxOutputLabel')}</span>
          <Input
            type="number"
            min={1}
            max={256000}
            value={cfg.maxTokens}
            aria-label={`${modelId} ${t('settings.models.maxOutputLabel')}`}
            placeholder="8192"
            className="font-mono text-ui-xs"
            onChange={(event) => onPatchModelConfig(modelId, 'maxTokens', event.target.value)}
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="flex min-h-[var(--control-h-xs)] items-center text-ui-xs font-medium text-fg-secondary">{t('cfg.localModel.fieldTemperature')}</span>
          <Input
            type="number"
            min={0}
            max={2}
            step={0.1}
            value={cfg.temperature}
            aria-label={`${modelId} ${t('cfg.localModel.fieldTemperature')}`}
            placeholder="0.7"
            className="font-mono text-ui-xs"
            onChange={(event) => onPatchModelConfig(modelId, 'temperature', event.target.value)}
          />
        </label>
      </div>

      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-ui-xs font-medium text-fg-secondary">{t('settings.models.reasoningLabel')}</span>
          <div className="flex flex-wrap items-center gap-1" role="radiogroup" aria-label={`${modelId} ${t('settings.models.reasoningLabel')}`}>
            {REASONING_EFFORT_OPTIONS.map((opt, index) => {
              const active = cfg.reasoningEffort === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  tabIndex={active || ((!cfg.reasoningEffort || isCustomEffort) && index === 0) ? 0 : -1}
                  onKeyDown={(event) => handleRadioGroupKeyDown(
                    event, index, REASONING_EFFORT_OPTIONS.length,
                    (next) => onPatchModelConfig(modelId, 'reasoningEffort', REASONING_EFFORT_OPTIONS[next].value),
                  )}
                  onClick={() => onPatchModelConfig(modelId, 'reasoningEffort', opt.value)}
                  className={cn(
                    'rounded-md border px-2 py-1 text-ui-xs font-medium transition-colors cursor-pointer select-none',
                    active
                      ? 'border-accent bg-accent text-accent-fg shadow-2xs'
                      : 'border-border-subtle bg-surface text-fg-secondary hover:border-border-default hover:text-fg-primary',
                  )}
                >
                  {t(opt.labelKey)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid items-end gap-3 @min-[460px]/editor:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-ui-xs text-fg-muted">
              {isCustomEffort
                ? t('settings.models.customEffortLabel', cfg.reasoningEffort)
                : t('settings.models.reasoningCustomPlaceholder')}
            </span>
            <Input
              value={isCustomEffort ? cfg.reasoningEffort : ''}
              aria-label={t('settings.models.customEffortAria', modelId)}
              placeholder={t('settings.models.reasoningCustomPlaceholder')}
              className="font-mono text-ui-xs"
              onChange={(event) => onPatchModelConfig(modelId, 'reasoningEffort', event.target.value || 'off')}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-ui-xs text-fg-muted">{t('settings.models.thinkingBudgetLabel')}</span>
            <Input
              type="number"
              min={1}
              max={1000000}
              step={1}
              value={cfg.thinkingBudget}
              aria-label={`${modelId} ${t('settings.models.thinkingBudgetLabel')}`}
              placeholder={t('settings.models.thinkingBudgetPlaceholder')}
              className="font-mono text-ui-xs"
              onChange={(event) => onPatchModelConfig(modelId, 'thinkingBudget', event.target.value)}
            />
          </label>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border-subtle/80 pt-3">
        <span className="text-ui-xs font-medium text-fg-secondary">{t('settings.models.capabilitiesLabel')}</span>
        <label className="inline-flex items-center gap-2 text-ui-xs text-fg-primary cursor-pointer">
          <Switch
            aria-label={`${modelId} ${t('settings.models.capVision')}`}
            checked={cfg.supportsVision}
            onCheckedChange={(checked) => onPatchModelConfig(modelId, 'supportsVision', checked)}
          />
          <span>{t('settings.models.capVision')}</span>
        </label>
        <label className="inline-flex items-center gap-2 text-ui-xs text-fg-primary cursor-pointer">
          <Switch
            aria-label={`${modelId} ${t('settings.models.capTools')}`}
            checked={cfg.supportsTools}
            onCheckedChange={(checked) => onPatchModelConfig(modelId, 'supportsTools', checked)}
          />
          <span>{t('settings.models.capTools')}</span>
        </label>
        <label className="inline-flex items-center gap-2 text-ui-xs text-fg-primary cursor-pointer">
          <Switch
            aria-label={`${modelId} ${t('settings.models.capJson')}`}
            checked={cfg.supportsJsonSchema}
            onCheckedChange={(checked) => onPatchModelConfig(modelId, 'supportsJsonSchema', checked)}
          />
          <span>{t('settings.models.capJson')}</span>
        </label>
        <label className="inline-flex items-center gap-2 text-ui-xs text-fg-primary cursor-pointer">
          <Switch
            aria-label={`${modelId} ${t('settings.models.capWebSearch')}`}
            checked={cfg.supportsWebSearch}
            onCheckedChange={(checked) => onPatchModelConfig(modelId, 'supportsWebSearch', checked)}
          />
          <span>{t('settings.models.capWebSearch')}</span>
        </label>
      </div>
    </div>
  );
}
