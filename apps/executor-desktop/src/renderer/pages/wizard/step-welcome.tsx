/**
 * 向导第 1 步：欢迎 + 功能概览 + 跳过入口。
 * 从 Wizard.tsx 拆出（R2 体积瘦身），props / testid / 行为不变。
 */
import React from 'react';
import foxImg from '../../assets/acf-fox.png';
import { CheckCircle2, ChevronRight, Link2, Monitor } from 'lucide-react';
import { Button, Card } from '../../ui';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import { lt } from '../../local-agent/texts';
import { tSession } from '../../local-agent/texts-session';
import { InlineNotice } from './wizard-bits';

const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

export interface StepWelcomeProps {
  onNext: () => void;
  onSkip: () => void;
  skipping: boolean;
  error: string | null;
  configured: boolean;
}

export default function StepWelcome({
  onNext,
  onSkip,
  skipping,
  error,
  configured,
}: StepWelcomeProps): React.JSX.Element {
  const features = [
    {
      icon: Link2,
      title: t('wizard.welcome.f1Title'),
      body: t('wizard.welcome.f1Body'),
    },
    {
      icon: Monitor,
      title: t('wizard.welcome.f2Title'),
      body: t('wizard.welcome.f2Body'),
    },
    {
      icon: CheckCircle2,
      title: t('wizard.welcome.f3Title'),
      body: t('wizard.welcome.f3Body'),
    },
  ];

  return (
    <>
      <div className="wizard-scroll">
        <div>
          <h1 className="wizard-title text-ui-xl font-semibold tracking-tight text-fg-primary outline-none" tabIndex={-1}>
            {t('wizard.welcome.title')}
          </h1>
          <p className="wizard-subtitle mt-1.5 text-ui-caption text-fg-muted leading-relaxed">
            {t('wizard.welcome.subtitle')}
          </p>
        </div>

        <div className="wizard-body flex flex-col gap-2.5">
          <Card className="wizard-welcome-brand flex items-center gap-3 bg-subtle/40 p-3">
            <img className="size-9 shrink-0 rounded-xl object-contain [filter:grayscale(1)_opacity(0.65)]" src={foxImg} alt="" draggable={false} />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-fg-primary">{t('wizard.welcome.heroTitle')}</div>
              <div className="mt-0.5 text-xs text-fg-muted leading-relaxed">{t('wizard.welcome.heroBody')}</div>
            </div>
          </Card>

          <Card className="divide-y divide-border-subtle overflow-hidden bg-surface">
            {features.map((item) => {
              const IconComp = item.icon;
              return (
                <div
                  key={item.title}
                  className="flex items-center gap-3 px-3 py-2"
                >
                  <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-subtle text-fg-primary">
                    <IconComp className="size-4" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-fg-primary">{item.title}</div>
                    <div className="mt-0.5 text-xs text-fg-muted leading-relaxed">{item.body}</div>
                  </div>
                </div>
              );
            })}
          </Card>
        </div>

        {configured && (
          <p className="text-xs text-fg-muted" data-testid="wizard-skip-keep-hint">
            {lt('localWb3.wizardFix.skipKeepHint')}
          </p>
        )}

        {error && (
          <InlineNotice
            tone="danger"
            role="alert"
            tabIndex={-1}
            data-testid="wizard-skip-error"
            className="wizard-error"
            action={
              <Button type="button" variant="secondary" size="xs" onClick={onSkip} disabled={skipping}>
                {lt('localWb3.wizardFix.skipRetry')}
              </Button>
            }
          >
            {error}
          </InlineNotice>
        )}
      </div>
      <div className="wizard-welcome-footer flex flex-col gap-2 border-t border-border-subtle">
        <div className="wizard-actions flex items-center justify-between gap-3">
          <Button
            type="button"
            variant="ghost"
            size="md"
            data-testid="wizard-skip-local"
            onClick={onSkip}
            disabled={skipping}
          >
            {tSession('localWb3.wizard.skip')}
          </Button>
          <Button variant="primary" size="md" onClick={onNext} disabled={skipping}>
            {t('wizard.welcome.start')}
            <ChevronRight className="size-4" aria-hidden="true" />
          </Button>
        </div>
        <p className="text-xs text-fg-muted" data-testid="wizard-offline-hint">
          {tSession('localWb3.wizard.offlineHint')}
        </p>
      </div>
    </>
  );
}
