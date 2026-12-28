import { ChevronRight, Cloud, Laptop, Plus } from 'lucide-react';
import { Button } from '../../ui';
import type { ModelsSectionController } from './models-section-state';

type Controller = ModelsSectionController;

export function TemplatePicker({
  t,
  locale,
  cloudPresets,
  localPresets,
  hasProviders,
  onApply,
  onCancel,
}: {
  t: Controller['t'];
  locale: Controller['locale'];
  cloudPresets: Controller['cloudPresets'];
  localPresets: Controller['localPresets'];
  hasProviders: boolean;
  onApply: Controller['applyPreset'];
  onCancel: Controller['returnToSelectedProvider'];
}) {
  return (
    <div className="space-y-5" data-testid="models-template-picker">
      <div className="flex items-start justify-between gap-3 border-b border-border-subtle pb-3.5">
        <div>
          <h3 className="text-ui-base font-semibold text-fg-primary">{t('settings.models.pickerTitle')}</h3>
          <p className="mt-0.5 text-ui-xs text-fg-muted">{t('settings.models.pickerDesc')}</p>
        </div>
        {hasProviders && (
          <Button type="button" variant="ghost" size="xs" onClick={onCancel}>
            {t('cfg.localModel.cancel')}
          </Button>
        )}
      </div>

      <div className="space-y-2.5">
        <div className="text-ui-xs font-semibold uppercase tracking-[0.06em] text-fg-subtle">{t('settings.models.pickerCloud')}</div>
        <div className="grid gap-2.5 @min-[420px]/editor:grid-cols-2 @min-[660px]/editor:grid-cols-3">
          {cloudPresets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              data-testid={`provider-preset-${preset.id}`}
              onClick={() => onApply(preset)}
              className="group flex items-center gap-3 rounded-xl border border-border-subtle bg-subtle/25 px-3.5 py-3 text-left transition-all hover:border-border-strong hover:bg-surface hover:shadow-2xs cursor-pointer"
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface text-fg-secondary group-hover:text-fg-primary">
                <Cloud className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-ui-sm font-medium text-fg-primary">
                  <span className="truncate">{preset.label}</span>
                  <span className="rounded bg-subtle px-1 py-0.25 font-mono text-ui-xs text-fg-muted">
                    {preset.models.length}
                  </span>
                </div>
                <div className="truncate text-ui-xs text-fg-muted">{locale === 'en' ? preset.enDesc : preset.zhDesc}</div>
              </div>
              <ChevronRight className="size-3.5 shrink-0 text-fg-subtle opacity-50 transition-transform group-hover:translate-x-0.5 group-hover:opacity-100" aria-hidden="true" />
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-2.5">
        <div className="text-ui-xs font-semibold uppercase tracking-[0.06em] text-fg-subtle">{t('settings.models.pickerLocal')}</div>
        <div className="grid gap-2.5 @min-[420px]/editor:grid-cols-2 @min-[660px]/editor:grid-cols-3">
          {localPresets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              data-testid={`provider-preset-${preset.id}`}
              onClick={() => onApply(preset)}
              className="group flex items-center gap-3 rounded-xl border border-border-subtle bg-subtle/25 px-3.5 py-3 text-left transition-all hover:border-border-strong hover:bg-surface hover:shadow-2xs cursor-pointer"
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface text-fg-secondary group-hover:text-fg-primary">
                <Laptop className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-ui-sm font-medium text-fg-primary">
                  <span className="truncate">{preset.label}</span>
                  <span className="rounded bg-subtle px-1 py-0.25 font-mono text-ui-xs text-fg-muted">
                    {preset.models.length}
                  </span>
                </div>
                <div className="truncate text-ui-xs text-fg-muted">{locale === 'en' ? preset.enDesc : preset.zhDesc}</div>
              </div>
              <ChevronRight className="size-3.5 shrink-0 text-fg-subtle opacity-50 transition-transform group-hover:translate-x-0.5 group-hover:opacity-100" aria-hidden="true" />
            </button>
          ))}

          <button
            type="button"
            data-testid="provider-preset-custom"
            onClick={() => onApply(null)}
            className="group flex items-center gap-3 rounded-xl border border-dashed border-border-default bg-subtle/15 px-3.5 py-3 text-left transition-all hover:border-border-strong hover:bg-surface cursor-pointer"
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface text-fg-secondary group-hover:text-fg-primary">
              <Plus className="size-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-ui-sm font-medium text-fg-primary">{t('settings.models.pickerCustom')}</div>
              <div className="truncate text-ui-xs text-fg-muted">{t('settings.models.pickerCustomDesc')}</div>
            </div>
            <ChevronRight className="size-3.5 shrink-0 text-fg-subtle opacity-50 transition-transform group-hover:translate-x-0.5 group-hover:opacity-100" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
