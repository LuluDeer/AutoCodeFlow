/**
 * Action-oriented enterprise Empty State Card (inspired by R8 + R10).
 *
 * Features:
 *  - Crisp dual-theme `--acf-*` surface with subtle ambient icon halo
 *  - Clear hierarchy: icon, title, description, primary CTA, secondary actions, quick tips
 *  - Compact density mode for sidebars, drawers, and sub-panels
 *  - Subtle GPU-composited entrance fade (`opacity` + `translateY`), disabled under
 *    `prefers-reduced-motion: reduce`
 *  - Keyboard-accessible buttons with optional shortcut hint badges and loading states
 */
import { useId } from 'react';
import type { ReactNode } from 'react';
import { BulbOutlined, InboxOutlined, LoadingOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import '../markdown/diff-and-empty-wave58.css';

export type SmartEmptyTone = 'neutral' | 'info' | 'warning';

export interface SmartEmptyAction {
  key?: string;
  label: ReactNode;
  onClick: () => void;
  icon?: ReactNode;
  disabled?: boolean;
  loading?: boolean;
  ariaLabel?: string;
  shortcutHint?: string;
  testId?: string;
}

export interface SmartEmptyQuickTip {
  key?: string;
  label: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  onClick?: () => void;
  ariaLabel?: string;
  testId?: string;
}

export interface SmartEmptyStateCardProps {
  /** Custom leading icon (falls back to subtle inbox icon when omitted) */
  icon?: ReactNode;
  /** Primary empty-state heading */
  title: ReactNode;
  /** Concise guidance explaining why this area is empty and what to do next */
  description?: ReactNode;
  /** Primary call-to-action button */
  primaryAction?: SmartEmptyAction;
  /** Optional secondary actions rendered beside the primary CTA */
  secondaryActions?: ReadonlyArray<SmartEmptyAction>;
  /** Optional quick tips or clickable starter prompts */
  quickTips?: ReadonlyArray<SmartEmptyQuickTip | string>;
  /** Optional custom heading for the quick-tips section */
  tipsLabel?: ReactNode;
  /** Compact spacing for drawers, cards, and narrow panels */
  compact?: boolean;
  /** Optional subtle visual tone for the icon halo */
  tone?: SmartEmptyTone;
  /** Optional explicit locale override */
  locale?: 'zh' | 'en';
  className?: string;
  testId?: string;
}

interface EmptyStateCopy {
  actionsAria: string;
  quickTipsLabel: string;
}

const EN_COPY: EmptyStateCopy = {
  actionsAria: 'Suggested actions',
  quickTipsLabel: 'Quick tips',
};

const ZH_COPY: EmptyStateCopy = {
  actionsAria: '推荐操作',
  quickTipsLabel: '快速提示',
};

function renderActionButton(
  action: SmartEmptyAction,
  variant: 'primary' | 'secondary',
  fallbackKey: string,
  defaultTestId: string,
) {
  const inactive = Boolean(action.disabled || action.loading);
  return (
    <button
      key={action.key ?? fallbackKey}
      type="button"
      className={`acf-w58-empty-btn acf-w58-empty-btn--${variant}`}
      data-testid={action.testId ?? defaultTestId}
      aria-label={action.ariaLabel}
      aria-busy={action.loading || undefined}
      disabled={inactive}
      onClick={() => {
        if (!inactive) action.onClick();
      }}
    >
      {action.loading ? (
        <LoadingOutlined aria-hidden="true" />
      ) : action.icon != null ? (
        <span aria-hidden="true">{action.icon}</span>
      ) : null}
      <span>{action.label}</span>
      {action.shortcutHint ? (
        <kbd className="acf-w58-empty-kbd" aria-hidden="true">
          {action.shortcutHint}
        </kbd>
      ) : null}
    </button>
  );
}

export function SmartEmptyStateCard({
  icon,
  title,
  description,
  primaryAction,
  secondaryActions = [],
  quickTips = [],
  tipsLabel,
  compact = false,
  tone = 'neutral',
  locale,
  className,
  testId = 'smart-empty-state-card',
}: SmartEmptyStateCardProps) {
  const { i18n } = useTranslation();
  const isEn = locale ? locale === 'en' : i18n.language.toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const titleId = useId();
  const tipsHeadingId = useId();
  const hasActions = Boolean(primaryAction) || secondaryActions.length > 0;
  const hasTips = quickTips.length > 0;

  const rootClassName = ['acf-w58-empty-card', className ?? ''].filter(Boolean).join(' ');

  return (
    <section
      className={rootClassName}
      data-testid={testId}
      data-compact={compact ? 'true' : 'false'}
      data-tone={tone}
      aria-labelledby={titleId}
    >
      <div className="acf-w58-empty-main">
        <div className="acf-w58-empty-icon" aria-hidden="true" data-testid={`${testId}-icon`}>
          {icon !== undefined ? icon : <InboxOutlined />}
        </div>

        <h3 id={titleId} className="acf-w58-empty-title" data-testid={`${testId}-title`}>
          {title}
        </h3>

        {description != null ? (
          <p className="acf-w58-empty-desc" data-testid={`${testId}-description`}>
            {description}
          </p>
        ) : null}

        {hasActions ? (
          <div
            className="acf-w58-empty-actions"
            role="group"
            aria-label={copy.actionsAria}
            data-testid={`${testId}-actions`}
          >
            {primaryAction
              ? renderActionButton(primaryAction, 'primary', 'primary', `${testId}-primary-action`)
              : null}
            {secondaryActions.map((action, idx) =>
              renderActionButton(
                action,
                'secondary',
                `secondary-${idx}`,
                `${testId}-secondary-action-${idx}`,
              ),
            )}
          </div>
        ) : null}
      </div>

      {hasTips ? (
        <div
          className="acf-w58-empty-tips"
          aria-labelledby={tipsHeadingId}
          data-testid={`${testId}-tips`}
        >
          <div id={tipsHeadingId} className="acf-w58-empty-tips-label">
            <BulbOutlined aria-hidden="true" />
            <span>{tipsLabel ?? copy.quickTipsLabel}</span>
          </div>

          <ul className="acf-w58-empty-tips-list">
            {quickTips.map((rawTip, idx) => {
              const tip: SmartEmptyQuickTip =
                typeof rawTip === 'string' ? { label: rawTip } : rawTip;
              const tipKey = tip.key ?? `tip-${idx}`;
              const tipTestId = tip.testId ?? `${testId}-tip-${idx}`;
              const bullet = (
                <span className="acf-w58-empty-tip-bullet" aria-hidden="true">
                  {tip.icon ?? idx + 1}
                </span>
              );
              const body = (
                <span className="acf-w58-empty-tip-body">
                  <span className="acf-w58-empty-tip-title">{tip.label}</span>
                  {tip.description != null ? (
                    <span className="acf-w58-empty-tip-desc">{tip.description}</span>
                  ) : null}
                </span>
              );

              return (
                <li key={tipKey}>
                  {tip.onClick ? (
                    <button
                      type="button"
                      className="acf-w58-empty-tip-btn"
                      data-testid={tipTestId}
                      aria-label={tip.ariaLabel}
                      onClick={tip.onClick}
                    >
                      {bullet}
                      {body}
                    </button>
                  ) : (
                    <div className="acf-w58-empty-tip-item" data-testid={tipTestId}>
                      {bullet}
                      {body}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

export default SmartEmptyStateCard;
