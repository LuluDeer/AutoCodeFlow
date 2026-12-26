/**
 * Zero-Token NL Intent Shortcut Strip (INNOV · nl-intent-router).
 *
 * Mounts inside Command Palette, Quick-Ask, and Local Agent composer areas to turn
 * natural-language queries (zh/en) into instant 0-token desktop jumps & playbooks,
 * with explicit two-step inline confirmation for high-risk actions (e.g. kill-switch).
 */
import React, { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, ShieldAlert, Zap } from 'lucide-react';
import { getRendererLocale } from '../../i18n';
import { Badge, cn } from '../../ui';
import {
  isFallbackToDigitalEmployee,
  routeNaturalLanguageIntent,
  type IntentMatch,
} from '../../utils/nl-intent-router';

export interface NlIntentShortcutStripProps {
  query: string;
  onExecute: (match: IntentMatch) => void;
  locale?: 'zh' | 'en';
  maxResults?: number;
  minConfidence?: number;
  compact?: boolean;
  testId?: string;
  className?: string;
}

const COPY = {
  zh: {
    ariaLabel: '零 Token 自然语言直达建议',
    badge: '0 Token 直达',
    confirmPrompt: (title: string) => `确认执行「${title}」？`,
    confirmBtn: '确认',
    cancelBtn: '取消',
    highRiskHint: '需确认',
  },
  en: {
    ariaLabel: 'Zero-token natural language shortcuts',
    badge: '0-Token',
    confirmPrompt: (title: string) => `Confirm "${title}"?`,
    confirmBtn: 'Confirm',
    cancelBtn: 'Cancel',
    highRiskHint: 'Confirm',
  },
} as const;

export function NlIntentShortcutStrip({
  query,
  onExecute,
  locale,
  maxResults = 3,
  minConfidence = 0.42,
  compact = false,
  testId = 'nl-intent-shortcut-strip',
  className,
}: NlIntentShortcutStripProps): React.JSX.Element | null {
  const [pendingConfirm, setPendingConfirm] = useState<IntentMatch | null>(null);
  const resolvedLocale = locale ?? getRendererLocale();
  const copy = COPY[resolvedLocale];

  const matches = useMemo(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) return [];
    const results = routeNaturalLanguageIntent(trimmed, {
      maxResults,
      minConfidence,
    });
    return results.filter((item) => !isFallbackToDigitalEmployee(item));
  }, [query, maxResults, minConfidence]);

  useEffect(() => {
    setPendingConfirm(null);
  }, [query]);

  if (matches.length === 0) return null;

  const titleOf = (item: IntentMatch): string =>
    resolvedLocale === 'en' ? item.titleEn : item.titleZh;
  const descOf = (item: IntentMatch): string =>
    resolvedLocale === 'en' ? item.descriptionEn : item.descriptionZh;

  const handleChipClick = (item: IntentMatch): void => {
    if (item.requiresConfirmation) {
      setPendingConfirm(item);
      return;
    }
    setPendingConfirm(null);
    onExecute(item);
  };

  return (
    <div
      role="region"
      aria-label={copy.ariaLabel}
      data-testid={testId}
      className={cn(
        'flex flex-wrap items-center gap-1.5',
        compact ? 'px-1 py-1' : 'border-b border-border-subtle bg-subtle/40 px-3 py-1.5',
        className,
      )}
    >
      <Badge tone="accent" size="sm" className="shrink-0">
        <Zap className="size-3 shrink-0" aria-hidden="true" />
        <span>{copy.badge}</span>
      </Badge>

      {pendingConfirm ? (
        <div
          role="alertdialog"
          aria-label={copy.confirmPrompt(titleOf(pendingConfirm))}
          data-testid={`${testId}-confirm`}
          className="inline-flex flex-wrap items-center gap-1.5 rounded-control border border-danger/35 bg-danger-soft px-2 py-0.5 text-ui-xs text-danger"
        >
          <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="font-medium">{copy.confirmPrompt(titleOf(pendingConfirm))}</span>
          <button
            type="button"
            data-testid={`${testId}-confirm-yes`}
            onClick={() => {
              const target = pendingConfirm;
              setPendingConfirm(null);
              onExecute(target);
            }}
            className="rounded-sm bg-danger px-1.5 py-0.5 text-ui-xs font-medium text-on-danger transition-colors hover:opacity-90 motion-reduce:transition-none cursor-pointer"
          >
            {copy.confirmBtn}
          </button>
          <button
            type="button"
            data-testid={`${testId}-confirm-no`}
            onClick={() => setPendingConfirm(null)}
            className="rounded-sm border border-border-default bg-elevated px-1.5 py-0.5 text-ui-xs text-fg-secondary transition-colors hover:bg-subtle motion-reduce:transition-none cursor-pointer"
          >
            {copy.cancelBtn}
          </button>
        </div>
      ) : (
        matches.map((item) => {
          const title = titleOf(item);
          const pct = Math.round(item.confidence * 100);
          return (
            <button
              key={item.intentId}
              type="button"
              data-testid={`${testId}-chip-${item.intentId}`}
              title={`${descOf(item)} (${pct}%)`}
              onClick={() => handleChipClick(item)}
              className={cn(
                'inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-ui-xs font-medium',
                'transition-colors duration-fast motion-reduce:transition-none cursor-pointer',
                item.requiresConfirmation
                  ? 'border-warning/35 bg-warning-soft/70 text-warning hover:bg-warning-soft'
                  : 'border-border-default bg-elevated text-fg-primary hover:border-accent/50 hover:bg-accent-soft/60 hover:text-accent',
              )}
            >
              {item.requiresConfirmation ? (
                <ShieldAlert className="size-3 shrink-0" aria-hidden="true" />
              ) : (
                <ArrowUpRight className="size-3 shrink-0 text-fg-muted" aria-hidden="true" />
              )}
              <span className="truncate">{title}</span>
              <span className="shrink-0 font-mono text-[10px] tabular-nums opacity-70">
                {item.requiresConfirmation ? copy.highRiskHint : `${pct}%`}
              </span>
            </button>
          );
        })
      )}
    </div>
  );
}

export default NlIntentShortcutStrip;
