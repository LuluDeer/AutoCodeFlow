/**
 * INNOV-1 · 本地异常哨兵胶囊横幅（SmartErrorDetectorBanner）。
 *
 * 零网络上传：纯本地调用 `detectErrorSnippet` 识别剪贴板中的报错堆栈并先完成敏感凭据脱敏。
 * 未命中或已忽略当前片段时严格返回 null（零界面噪音）；命中时以高对比、克制的桌面端语义令牌
 * 提示条展示异常分类、核心报错摘要、脱敏保护徽标与「一键派数字员工诊断 / 忽略」操作。
 */
import React, { useMemo, useState } from 'react';
import { AlertTriangle, ShieldCheck, Sparkles, X } from 'lucide-react';
import { getRendererLocale } from '../i18n';
import { Badge, Button, cn, type StatusTone } from '../ui';
import {
  detectErrorSnippet,
  getCategoryLabel,
  type DetectedErrorSnippet,
  type ErrorCategory,
} from '../utils/smart-error-detector';

export type SmartErrorBannerLocale = 'zh' | 'en';

export interface SmartErrorDetectorBannerProps {
  clipboardText?: string | null;
  onDiagnose: (prompt: string, detection: DetectedErrorSnippet) => void;
  onDismiss?: () => void;
  locale?: SmartErrorBannerLocale;
  className?: string;
}

export interface SmartErrorBannerTexts {
  readonly ariaLabel: string;
  readonly bannerTitle: string;
  readonly diagnoseAction: string;
  readonly dismissAction: string;
  readonly dismissAria: string;
  readonly localOnlyBadge: string;
  readonly redactedBadge: (count: number) => string;
}

export const SMART_ERROR_BANNER_TEXTS: Readonly<
  Record<SmartErrorBannerLocale, SmartErrorBannerTexts>
> = {
  zh: {
    ariaLabel: '检测到异常日志，可一键派数字员工排障',
    bannerTitle: '检测到异常日志',
    diagnoseAction: '派数字员工诊断',
    dismissAction: '忽略',
    dismissAria: '忽略当前异常日志提示',
    localOnlyBadge: '本地识别 · 零上传',
    redactedBadge: (count: number) => `已自动脱敏 ${count} 处敏感项`,
  },
  en: {
    ariaLabel: 'Error log detected. One-click dispatch to AI Employee for diagnosis.',
    bannerTitle: 'Error log detected',
    diagnoseAction: 'Diagnose with AI Employee',
    dismissAction: 'Dismiss',
    dismissAria: 'Dismiss detected error log suggestion',
    localOnlyBadge: 'Local rules · Zero upload',
    redactedBadge: (count: number) =>
      `Redacted ${count} sensitive ${count === 1 ? 'item' : 'items'}`,
  },
};

const CATEGORY_TONE_MAP: Readonly<Record<ErrorCategory, StatusTone>> = {
  k8s: 'danger',
  oom_exit: 'danger',
  http_5xx: 'danger',
  database: 'danger',
  network: 'warning',
  runtime_stack: 'warning',
  typescript: 'info',
};

export function SmartErrorDetectorBanner({
  clipboardText,
  onDiagnose,
  onDismiss,
  locale,
  className,
}: SmartErrorDetectorBannerProps): React.JSX.Element | null {
  const [dismissedText, setDismissedText] = useState<string | null>(null);

  const detection = useMemo(() => detectErrorSnippet(clipboardText), [clipboardText]);

  if (!detection || (typeof clipboardText === 'string' && dismissedText === clipboardText)) {
    return null;
  }

  const resolvedLocale: SmartErrorBannerLocale = locale ?? getRendererLocale();
  const copy = SMART_ERROR_BANNER_TEXTS[resolvedLocale];
  const categoryLabel = getCategoryLabel(detection.category, resolvedLocale);
  const categoryTone = CATEGORY_TONE_MAP[detection.category];
  const isDangerTone = categoryTone === 'danger';

  const handleDiagnose = (): void => {
    const prompt =
      resolvedLocale === 'zh' ? detection.suggestedPromptZh : detection.suggestedPromptEn;
    onDiagnose(prompt, detection);
  };

  const handleDismiss = (): void => {
    setDismissedText(typeof clipboardText === 'string' ? clipboardText : null);
    onDismiss?.();
  };

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={copy.ariaLabel}
      data-testid="smart-error-detector-banner"
      data-category={detection.category}
      data-confidence={detection.confidence}
      className={cn(
        'acf-fade-up motion-reduce:animate-none motion-reduce:transition-none',
        'flex flex-wrap items-center justify-between gap-3 rounded-card border bg-elevated px-3.5 py-2.5 text-fg-primary shadow-xs',
        'transition-colors duration-fast ease-standard',
        isDangerTone ? 'border-danger/30' : 'border-warning/30',
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <div
          className={cn(
            'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-control',
            isDangerTone ? 'bg-danger-soft text-danger' : 'bg-warning-soft text-warning',
          )}
          aria-hidden="true"
        >
          <AlertTriangle className="size-4" />
        </div>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className="text-ui-xs font-semibold text-fg-primary"
              data-testid="smart-error-title"
            >
              {copy.bannerTitle}
            </span>

            <Badge
              tone={categoryTone}
              size="sm"
              data-testid="smart-error-category-badge"
            >
              {categoryLabel}
            </Badge>

            {detection.redactionCount > 0 ? (
              <Badge
                tone="success"
                size="sm"
                data-testid="smart-error-redaction-badge"
              >
                <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
                <span>{copy.redactedBadge(detection.redactionCount)}</span>
              </Badge>
            ) : (
              <Badge
                tone="neutral"
                size="sm"
                data-testid="smart-error-local-badge"
              >
                <ShieldCheck className="size-3 shrink-0 text-success" aria-hidden="true" />
                <span>{copy.localOnlyBadge}</span>
              </Badge>
            )}
          </div>

          <p
            className="min-w-0 truncate rounded-sm border border-border-subtle bg-subtle px-2 py-0.5 font-mono text-ui-xs text-fg-secondary"
            title={detection.headline}
            data-testid="smart-error-headline"
          >
            {detection.headline}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <Button
          type="button"
          variant="primary"
          size="sm"
          data-testid="smart-error-diagnose-btn"
          onClick={handleDiagnose}
        >
          <Sparkles className="size-3.5" aria-hidden="true" />
          <span>{copy.diagnoseAction}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="smart-error-dismiss-btn"
          aria-label={copy.dismissAria}
          onClick={handleDismiss}
        >
          <X className="size-3.5" aria-hidden="true" />
          <span>{copy.dismissAction}</span>
        </Button>
      </div>
    </div>
  );
}

export default SmartErrorDetectorBanner;
