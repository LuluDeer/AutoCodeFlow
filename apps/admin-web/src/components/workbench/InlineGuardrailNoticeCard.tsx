/**
 * Calm amber shield card for guardrail-blocked workbench turns/tools
 * (inspired by R8 #8).
 *
 * Features:
 * - Calm protective amber palette using `--cx-warn-*` / `--acf-color-warning-*`
 *   semantic tokens (never harsh crimson error red);
 * - Monospace policy ID pill + optional policy name, blocked tool tag, and
 *   localized timestamp (`formatDateTime`);
 * - Clickable "Try instead" safe-alternative chips that prefill the composer
 *   with crisp micro-feedback;
 * - Optional policy inspection & exception-request hooks;
 * - Full light/dark theme fidelity and `prefers-reduced-motion` awareness.
 */
import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { Tooltip } from 'antd';
import {
  ArrowRightOutlined,
  CheckOutlined,
  FileProtectOutlined,
  SafetyCertificateOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import { formatDateTime } from '../../utils/timeFormat';

export interface GuardrailSafeAlternative {
  id: string;
  /** Concise chip label shown to operator. */
  label: string;
  /** Safe prompt text prefilled into the composer when clicked. */
  prompt: string;
  /** Optional short rationale shown in tooltip. */
  description?: string | null;
}

export interface InlineGuardrailNoticeCardProps {
  /** Stable guardrail policy identifier (e.g. `POL-PROD-WRITE-01`). */
  policyId: string;
  /** Optional human-readable policy name. */
  policyName?: string | null;
  /** Clear explanation of why the turn or tool call was blocked. */
  reason: string;
  /** Optional custom heading (defaults to localized calm guardrail title). */
  title?: string | null;
  /** Optional blocked tool name (e.g. `shell.exec`, `k8s.delete`). */
  blockedToolName?: string | null;
  /** Optional timestamp of the block event (formatted via `formatDateTime`). */
  blockedAt?: string | number | Date | null;
  /** Clickable safe alternatives that prefill the workbench composer. */
  alternatives?: readonly GuardrailSafeAlternative[];
  /** Called when operator clicks a safe-alternative chip. */
  onSelectAlternative?: (
    prompt: string,
    alternative: GuardrailSafeAlternative,
  ) => void;
  /** Optional callback to inspect policy details. */
  onViewPolicy?: (policyId: string) => void;
  /** Optional callback to request one-time approval/exception. */
  onRequestException?: (policyId: string) => void;
  /** Disable interactive chips and actions (e.g. session ended). */
  disabled?: boolean;
  /** Compact density for nested tool folds or dense timeline rows. */
  compact?: boolean;
  className?: string;
}

interface GuardrailCardCopy {
  defaultTitle: string;
  regionAria: (policyId: string) => string;
  policyPillTooltip: (policyId: string, policyName?: string | null) => string;
  tryInsteadLabel: string;
  prefilledBadge: string;
  viewPolicyBtn: string;
  requestExceptionBtn: string;
  chipTooltipPrefix: string;
}

const EN_COPY: GuardrailCardCopy = {
  defaultTitle: 'Action paused by guardrail',
  regionAria: (policyId) => `Guardrail notice for policy ${policyId}`,
  policyPillTooltip: (policyId, policyName) =>
    policyName ? `${policyId} · ${policyName}` : `Policy ${policyId}`,
  tryInsteadLabel: 'Try instead',
  prefilledBadge: 'Prefilled',
  viewPolicyBtn: 'View policy',
  requestExceptionBtn: 'Request exception',
  chipTooltipPrefix: 'Prefill composer',
};

const ZH_COPY: GuardrailCardCopy = {
  defaultTitle: '安全策略已拦截此操作',
  regionAria: (policyId) => `安全护栏提示，策略编号 ${policyId}`,
  policyPillTooltip: (policyId, policyName) =>
    policyName ? `${policyId} · ${policyName}` : `策略编号 ${policyId}`,
  tryInsteadLabel: '改用以下安全方案',
  prefilledBadge: '已填入输入框',
  viewPolicyBtn: '查看策略',
  requestExceptionBtn: '申请例外审批',
  chipTooltipPrefix: '填入输入框',
};

const PREFILL_FEEDBACK_MS = 1600;

const EXPLICIT_CHIP_TRANSITION =
  'background-color var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1)), ' +
  'border-color var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1)), ' +
  'color var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1)), ' +
  'transform var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1))';

export const InlineGuardrailNoticeCard = memo(function InlineGuardrailNoticeCard({
  policyId,
  policyName = null,
  reason,
  title = null,
  blockedToolName = null,
  blockedAt = null,
  alternatives = [],
  onSelectAlternative,
  onViewPolicy,
  onRequestException,
  disabled = false,
  compact = false,
  className,
}: InlineGuardrailNoticeCardProps) {
  const { i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en') ?? false;
  const copy = isEn ? EN_COPY : ZH_COPY;
  const reducedMotion = prefersReducedMotion();

  const [prefilledId, setPrefilledId] = useState<string | null>(null);
  const [hoveredChipId, setHoveredChipId] = useState<string | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
        feedbackTimerRef.current = null;
      }
    },
    [],
  );

  const handleChipClick = useCallback(
    (alt: GuardrailSafeAlternative) => {
      if (disabled) return;
      onSelectAlternative?.(alt.prompt, alt);
      setPrefilledId(alt.id);
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
      feedbackTimerRef.current = window.setTimeout(() => {
        setPrefilledId(null);
        feedbackTimerRef.current = null;
      }, PREFILL_FEEDBACK_MS);
    },
    [disabled, onSelectAlternative],
  );

  const formattedTime = blockedAt ? formatDateTime(blockedAt) : null;
  const transitionStyle = reducedMotion ? 'none' : EXPLICIT_CHIP_TRANSITION;
  const heading = title?.trim() || copy.defaultTitle;

  const chipStyle = (id: string, isPrefilled: boolean): CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    padding: compact ? '3px 8px' : '4px 10px',
    borderRadius: 999,
    border: isPrefilled
      ? '1px solid var(--cx-success-line, var(--acf-color-success-border))'
      : hoveredChipId === id && !disabled
        ? '1px solid var(--cx-warn, var(--acf-color-warning))'
        : '1px solid var(--cx-warn-line, var(--acf-color-warning-border))',
    backgroundColor: isPrefilled
      ? 'var(--cx-success-soft, var(--acf-color-success-bg))'
      : hoveredChipId === id && !disabled
        ? 'var(--cx-surface-2, var(--acf-color-surface-raised))'
        : 'var(--cx-surface, var(--acf-color-surface))',
    color: isPrefilled
      ? 'var(--cx-success, var(--acf-color-success-text))'
      : 'var(--cx-ink, var(--acf-color-text))',
    fontSize: 12,
    fontWeight: 500,
    lineHeight: 1.35,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.58 : 1,
    transform:
      !reducedMotion && !disabled && hoveredChipId === id
        ? 'translateY(-1px)'
        : 'translateY(0)',
    transition: transitionStyle,
  });

  const secondaryLinkStyle: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '2px 6px',
    border: 'none',
    borderRadius: 'var(--acf-radius-sm, 6px)',
    backgroundColor: 'transparent',
    color: 'var(--cx-warn, var(--acf-color-warning-text))',
    fontSize: 11,
    fontWeight: 600,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.55 : 1,
    transition: transitionStyle,
  };

  return (
    <section
      role="status"
      aria-label={copy.regionAria(policyId)}
      data-testid="inline-guardrail-notice-card"
      data-policy-id={policyId}
      data-selection-quote-ignore="true"
      className={className}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: compact ? 8 : 10,
        padding: compact ? '10px 12px' : '12px 14px',
        borderRadius: 'var(--acf-radius-md, 10px)',
        border: '1px solid var(--cx-warn-line, var(--acf-color-warning-border))',
        borderInlineStart: '3px solid var(--cx-warn, var(--acf-color-warning))',
        backgroundColor: 'var(--cx-warn-soft, var(--acf-color-warning-bg))',
        color: 'var(--cx-ink, var(--acf-color-text))',
      }}
    >
      {/* Header row: shield icon + calm title + policy pill + tool + time */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          gap: 10,
          minWidth: 0,
        }}
      >
        <span
          aria-hidden="true"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: compact ? 24 : 28,
            height: compact ? 24 : 28,
            borderRadius: 'var(--acf-radius-sm, 6px)',
            backgroundColor: 'var(--cx-surface, var(--acf-color-surface))',
            border: '1px solid var(--cx-warn-line, var(--acf-color-warning-border))',
            color: 'var(--cx-warn, var(--acf-color-warning))',
            fontSize: compact ? 13 : 15,
            flexShrink: 0,
          }}
        >
          <SafetyCertificateOutlined />
        </span>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 auto', minWidth: 0 }}>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <span
              style={{
                fontSize: compact ? 12 : 13,
                fontWeight: 600,
                color: 'var(--cx-ink, var(--acf-color-text))',
              }}
            >
              {heading}
            </span>

            <Tooltip title={copy.policyPillTooltip(policyId, policyName)}>
              <span
                data-testid="guardrail-policy-id"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '1px 7px',
                  borderRadius: 999,
                  border: '1px solid var(--cx-warn-line, var(--acf-color-warning-border))',
                  backgroundColor: 'var(--cx-surface, var(--acf-color-surface))',
                  color: 'var(--cx-warn, var(--acf-color-warning-text))',
                  fontFamily: 'var(--acf-font-family-mono, monospace)',
                  fontSize: 11,
                  fontWeight: 600,
                  lineHeight: 1.5,
                }}
              >
                <FileProtectOutlined aria-hidden="true" style={{ fontSize: 10 }} />
                <span>{policyId}</span>
              </span>
            </Tooltip>

            {blockedToolName ? (
              <span
                data-testid="guardrail-blocked-tool"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '1px 7px',
                  borderRadius: 'var(--acf-radius-sm, 6px)',
                  border: '1px solid var(--cx-border, var(--acf-color-border))',
                  backgroundColor: 'var(--cx-surface, var(--acf-color-surface))',
                  color: 'var(--cx-ink-2, var(--acf-color-text-secondary))',
                  fontFamily: 'var(--acf-font-family-mono, monospace)',
                  fontSize: 11,
                  lineHeight: 1.5,
                }}
              >
                <ToolOutlined aria-hidden="true" style={{ fontSize: 10 }} />
                <span>{blockedToolName}</span>
              </span>
            ) : null}

            {formattedTime ? (
              <time
                data-testid="guardrail-blocked-at"
                style={{
                  marginInlineStart: 'auto',
                  fontSize: 11,
                  fontVariantNumeric: 'tabular-nums',
                  color: 'var(--cx-ink-3, var(--acf-color-text-tertiary))',
                }}
              >
                {formattedTime}
              </time>
            ) : null}
          </div>

          <p
            data-testid="guardrail-reason"
            style={{
              margin: 0,
              fontSize: compact ? 12 : 13,
              lineHeight: 1.5,
              color: 'var(--cx-ink-2, var(--acf-color-text-secondary))',
            }}
          >
            {reason}
          </p>
        </div>
      </div>

      {/* Try instead safe-alternative chips */}
      {alternatives.length > 0 ? (
        <div
          data-testid="guardrail-alternatives"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            paddingTop: 6,
            borderTop: '1px solid var(--cx-warn-line, var(--acf-color-warning-border))',
          }}
        >
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: 'var(--cx-warn, var(--acf-color-warning-text))',
            }}
          >
            {copy.tryInsteadLabel}
          </span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {alternatives.map((alt) => {
              const isPrefilled = prefilledId === alt.id;
              const tooltipTitle = alt.description
                ? `${alt.description} · ${alt.prompt}`
                : `${copy.chipTooltipPrefix} · ${alt.prompt}`;
              return (
                <Tooltip key={alt.id} title={tooltipTitle} placement="top">
                  <button
                    type="button"
                    data-testid="guardrail-alternative-chip"
                    data-alternative-id={alt.id}
                    data-prefilled={isPrefilled ? 'true' : 'false'}
                    disabled={disabled}
                    onClick={() => handleChipClick(alt)}
                    onMouseEnter={() => setHoveredChipId(alt.id)}
                    onMouseLeave={() =>
                      setHoveredChipId((prev) => (prev === alt.id ? null : prev))
                    }
                    style={chipStyle(alt.id, isPrefilled)}
                  >
                    {isPrefilled ? (
                      <CheckOutlined aria-hidden="true" style={{ fontSize: 11 }} />
                    ) : (
                      <ArrowRightOutlined
                        aria-hidden="true"
                        style={{
                          fontSize: 10,
                          color: 'var(--cx-warn, var(--acf-color-warning))',
                        }}
                      />
                    )}
                    <span>{isPrefilled ? copy.prefilledBadge : alt.label}</span>
                  </button>
                </Tooltip>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Optional secondary policy / exception actions */}
      {onViewPolicy || onRequestException ? (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 8,
            paddingTop: alternatives.length > 0 ? 0 : 4,
          }}
        >
          {onViewPolicy ? (
            <button
              type="button"
              data-testid="guardrail-view-policy"
              disabled={disabled}
              onClick={() => onViewPolicy(policyId)}
              style={secondaryLinkStyle}
            >
              {copy.viewPolicyBtn}
            </button>
          ) : null}
          {onRequestException ? (
            <button
              type="button"
              data-testid="guardrail-request-exception"
              disabled={disabled}
              onClick={() => onRequestException(policyId)}
              style={secondaryLinkStyle}
            >
              {copy.requestExceptionBtn}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
});

InlineGuardrailNoticeCard.displayName = 'InlineGuardrailNoticeCard';

export default InlineGuardrailNoticeCard;
