/**
 * 向导第 5 步：确认配置 + 开机自启选项。
 * 从 Wizard.tsx 拆出（R2 体积瘦身），props / testid / 行为不变。
 */
import React from 'react';
import { Activity, Check, ChevronLeft, Clock, Monitor } from 'lucide-react';
import { Button, Card } from '../../ui';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import type { WizardForm } from './wizard-form';
import { InlineNotice, Toggle } from './wizard-bits';

const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

export interface StepFinishProps {
  form: WizardForm;
  bindHost: string;
  onChange: (k: keyof WizardForm, v: unknown) => void;
  onBack: () => void;
  onFinish: () => void;
  saving: boolean;
  error: string | null;
}

export default function StepFinish({
  form,
  bindHost,
  onChange,
  onBack,
  onFinish,
  saving,
  error,
}: StepFinishProps): React.JSX.Element {
  const summaryRows = [
    { key: 'api', label: t('wizard.finish.keyApi'), value: form.adminApiUrl },
    { key: 'name', label: t('wizard.finish.keyName'), value: form.executorName },
    { key: 'port', label: t('wizard.finish.keyPort'), value: String(form.executorPort) },
    { key: 'bindHost', label: t('wizard.finish.keyBindHost'), value: bindHost },
    { key: 'public', label: t('wizard.finish.keyPublic'), value: form.executorAddressPublic || t('ui.publicAuto', form.executorPort) },
    { key: 'source', label: t('wizard.finish.keySource'), value: form.uvPythonInstallMirror ? t('wizard.finish.sourceMirror') : t('wizard.finish.sourceOfficial') },
    { key: 'pull', label: t('wizard.finish.keyPull'), value: form.pullMode ? t('wizard.finish.pullOn') : t('wizard.finish.pullOff') },
  ];

  return (
    <>
      <div className="wizard-scroll">
        <div>
          <h1 className="wizard-title text-ui-xl font-semibold tracking-tight text-fg-primary outline-none" tabIndex={-1}>
            {t('wizard.finish.title')}
          </h1>
          <p className="wizard-subtitle mt-1.5 text-ui-caption text-fg-muted leading-relaxed">
            {t('wizard.finish.subtitle')}
          </p>
        </div>

        <div className="wizard-body flex flex-col gap-4">
          <Card className="divide-y divide-border-subtle overflow-hidden bg-surface">
            {summaryRows.map((row) => (
              <div key={row.key} className="flex items-baseline justify-between gap-4 px-4 py-2 text-ui-sm">
                <span className="shrink-0 text-fg-muted">{row.label}</span>
                <span className="min-w-0 select-text text-right font-mono tabular-nums text-fg-primary">{row.value}</span>
              </div>
            ))}
          </Card>

          <div className="divide-y divide-border-subtle rounded-xl border border-border-subtle bg-surface">
            <div className="flex items-center justify-between gap-4 px-4 py-3.5">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-fg-primary">{t('wizard.finish.autoRunTitle')}</div>
                <div className="mt-0.5 text-xs text-fg-muted">{t('wizard.finish.autoRunDesc')}</div>
              </div>
              <Toggle
                id="autoStartExecutor"
                label={t('wizard.finish.autoRunTitle')}
                checked={form.autoStartExecutor}
                onChange={(v) => onChange('autoStartExecutor', v)}
              />
            </div>
            <div className="flex items-center justify-between gap-4 px-4 py-3.5">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-fg-primary">{t('wizard.finish.autoLaunchTitle')}</div>
                <div className="mt-0.5 text-xs text-fg-muted">{t('wizard.finish.autoLaunchDesc')}</div>
              </div>
              <Toggle
                id="autoStart"
                label={t('wizard.finish.autoLaunchTitle')}
                checked={form.autoStart}
                onChange={(v) => onChange('autoStart', v)}
              />
            </div>
          </div>

          <Card className="flex flex-col gap-2 bg-subtle/30 p-3.5 text-xs text-fg-muted">
            <div className="flex items-center gap-2">
              <Monitor className="size-3.5 shrink-0 text-fg-secondary" aria-hidden="true" />
              <span>{t('wizard.finish.aftercare1')}</span>
            </div>
            <div className="flex items-center gap-2">
              <Activity className="size-3.5 shrink-0 text-fg-secondary" aria-hidden="true" />
              <span>{t('wizard.finish.aftercare2')}</span>
            </div>
            <div className="flex items-center gap-2">
              <Clock className="size-3.5 shrink-0 text-fg-secondary" aria-hidden="true" />
              <span>{t('wizard.finish.aftercare3')}</span>
            </div>
          </Card>
        </div>

        {error && (
          <InlineNotice tone="danger" role="alert" tabIndex={-1} className="wizard-error">
            {error}
          </InlineNotice>
        )}
      </div>
      <div className="wizard-actions flex items-center justify-between gap-2 border-t border-border-subtle">
        <Button variant="secondary" onClick={onBack} disabled={saving}>
          <ChevronLeft className="size-4" aria-hidden="true" />
          {t('wizard.back')}
        </Button>
        <Button variant="primary" size="md" onClick={onFinish} disabled={saving} loading={saving}>
          {saving ? (
            t('wizard.finish.launching')
          ) : (
            <>
              {t('wizard.finish.done')}
              <Check className="size-4" aria-hidden="true" />
            </>
          )}
        </Button>
      </div>
    </>
  );
}
