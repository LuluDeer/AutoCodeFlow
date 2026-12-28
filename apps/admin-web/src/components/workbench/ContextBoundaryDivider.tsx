/**
 * Inline dashed hairline divider marking a compacted or shadowed context window
 * boundary inside the workbench timeline (inspired by R7 #7).
 *
 * Features:
 * - Flanking dashed hairlines with a calm floating capsule;
 * - Preserved constraint count badge (`tabular-nums`) with optional constraint
 *   preview list and saved-token tooltip (`groupDigits`);
 * - `[View Summary]` action: delegates to `onViewSummary` when provided, or
 *   smoothly toggles an inline collapsible summary panel when `summaryText` /
 *   `preservedConstraints` is supplied;
 * - `[Fork before cut]` action to branch from the pre-compaction state;
 * - Full light/dark `--cx-*` / `--acf-*` tokens and `prefers-reduced-motion` support.
 */
import {
  memo,
  useCallback,
  useState,
  type CSSProperties,
} from 'react';
import { Tooltip } from 'antd';
import {
  CompressOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  ForkOutlined,
  LoadingOutlined,
  PushpinOutlined,
  ScissorOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { groupDigits } from '../../utils/number-format';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import { formatDateTime } from '../../utils/timeFormat';

export type ContextBoundaryVariant = 'compacted' | 'shadowed';

export interface ContextBoundaryDividerProps {
  /** Boundary kind: `compacted` (summarized) or `shadowed` (trimmed out of window). */
  variant?: ContextBoundaryVariant;
  /** Step sequence right before the cut (passed back to `onForkBeforeCut`). */
  cutBeforeStepSeq?: number | null;
  /** Number of historical steps folded behind this boundary. */
  foldedStepCount?: number | null;
  /** Count of pinned/preserved constraints carried across the cut. */
  preservedConstraintCount: number;
  /** Optional concise preview strings of preserved constraints. */
  preservedConstraints?: readonly string[];
  /** Optional estimated tokens saved by compaction. */
  savedTokens?: number | null;
  /** Optional compaction summary text (supports inline toggle when `onViewSummary` is absent). */
  summaryText?: string | null;
  /** Optional compaction timestamp (formatted via `formatDateTime`). */
  compactedAt?: string | number | Date | null;
  /** Invoked when operator clicks `[View Summary]` (e.g. open CompactionPreviewModal). */
  onViewSummary?: () => void;
  /** Invoked when operator clicks `[Fork before cut]`. */
  onForkBeforeCut?: (cutBeforeStepSeq: number | null) => void;
  /** Disable `[Fork before cut]` (e.g. while session is actively running). */
  forkDisabled?: boolean;
  /** Loading state for `[Fork before cut]`. */
  forkLoading?: boolean;
  /** Initial expanded state when using the inline summary panel. */
  defaultSummaryExpanded?: boolean;
  className?: string;
}

interface BoundaryCopy {
  separatorAria: (variant: ContextBoundaryVariant, preservedCount: number) => string;
  compactedTitle: string;
  shadowedTitle: string;
  foldedSteps: (count: number) => string;
  preservedBadge: (count: number) => string;
  savedTokensLabel: (formatted: string) => string;
  viewSummaryBtn: string;
  hideSummaryBtn: string;
  forkBeforeCutBtn: string;
  forkTooltip: (seq: number | null) => string;
  summaryHeading: string;
  constraintsHeading: (count: number) => string;
}

const EN_COPY: BoundaryCopy = {
  separatorAria: (variant, preserved) =>
    variant === 'shadowed'
      ? `Context window shadowed boundary, ${preserved} constraints preserved`
      : `Context compacted boundary, ${preserved} constraints preserved`,
  compactedTitle: 'Context compacted',
  shadowedTitle: 'Context window shadowed',
  foldedSteps: (count) => `${count} steps folded`,
  preservedBadge: (count) =>
    count === 1 ? '1 constraint preserved' : `${count} constraints preserved`,
  savedTokensLabel: (formatted) => `${formatted} tokens saved`,
  viewSummaryBtn: 'View Summary',
  hideSummaryBtn: 'Hide Summary',
  forkBeforeCutBtn: 'Fork before cut',
  forkTooltip: (seq) =>
    seq !== null
      ? `Fork a new branch before step #${seq}`
      : 'Fork a new branch from the state before this cut',
  summaryHeading: 'Compacted summary',
  constraintsHeading: (count) => `Preserved constraints (${count})`,
};

const ZH_COPY: BoundaryCopy = {
  separatorAria: (variant, preserved) =>
    variant === 'shadowed'
      ? `上下文窗口截断边界，已保留 ${preserved} 项约束`
      : `上下文压缩边界，已保留 ${preserved} 项约束`,
  compactedTitle: '上下文已压缩',
  shadowedTitle: '上下文窗口已截断',
  foldedSteps: (count) => `已折叠 ${count} 步`,
  preservedBadge: (count) => `保留 ${count} 项约束`,
  savedTokensLabel: (formatted) => `节省 ${formatted} tokens`,
  viewSummaryBtn: '查看摘要',
  hideSummaryBtn: '收起摘要',
  forkBeforeCutBtn: '从截断前复刻',
  forkTooltip: (seq) =>
    seq !== null
      ? `从第 #${seq} 步之前的状态创建新分支`
      : '从此边界之前的上下文状态创建新分支',
  summaryHeading: '压缩摘要',
  constraintsHeading: (count) => `已保留约束（${count}）`,
};

const EXPLICIT_ACTION_TRANSITION =
  'background-color var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1)), ' +
  'border-color var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1)), ' +
  'color var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1)), ' +
  'opacity var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1))';

export const ContextBoundaryDivider = memo(function ContextBoundaryDivider({
  variant = 'compacted',
  cutBeforeStepSeq = null,
  foldedStepCount = null,
  preservedConstraintCount,
  preservedConstraints = [],
  savedTokens = null,
  summaryText = null,
  compactedAt = null,
  onViewSummary,
  onForkBeforeCut,
  forkDisabled = false,
  forkLoading = false,
  defaultSummaryExpanded = false,
  className,
}: ContextBoundaryDividerProps) {
  const { i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en') ?? false;
  const copy = isEn ? EN_COPY : ZH_COPY;
  const reducedMotion = prefersReducedMotion();

  const [inlineExpanded, setInlineExpanded] = useState(defaultSummaryExpanded);
  const [hoveredBtn, setHoveredBtn] = useState<'summary' | 'fork' | null>(null);

  const safePreservedCount = Math.max(0, Math.trunc(preservedConstraintCount));
  const hasInlineSummary = Boolean(
    (summaryText && summaryText.trim().length > 0) || preservedConstraints.length > 0,
  );
  const canViewSummary = Boolean(onViewSummary || hasInlineSummary);
  const usesInlineToggle = !onViewSummary && hasInlineSummary;

  const handleViewSummaryClick = useCallback(() => {
    if (onViewSummary) {
      onViewSummary();
      return;
    }
    if (hasInlineSummary) {
      setInlineExpanded((prev) => !prev);
    }
  }, [hasInlineSummary, onViewSummary]);

  const handleForkClick = useCallback(() => {
    if (forkDisabled || forkLoading || !onForkBeforeCut) return;
    onForkBeforeCut(cutBeforeStepSeq ?? null);
  }, [cutBeforeStepSeq, forkDisabled, forkLoading, onForkBeforeCut]);

  const transitionStyle = reducedMotion ? 'none' : EXPLICIT_ACTION_TRANSITION;
  const formattedTime = compactedAt ? formatDateTime(compactedAt) : null;
  const formattedSavedTokens =
    typeof savedTokens === 'number' && Number.isFinite(savedTokens) && savedTokens > 0
      ? groupDigits(savedTokens)
      : null;

  const isShadowed = variant === 'shadowed';
  const accentColor = isShadowed
    ? 'var(--cx-warn, var(--acf-color-warning))'
    : 'var(--cx-info, var(--acf-color-info))';
  const badgeBg = isShadowed
    ? 'var(--cx-warn-soft, var(--acf-color-warning-bg))'
    : 'var(--cx-info-soft, var(--acf-color-info-bg))';
  const badgeBorder = isShadowed
    ? 'var(--cx-warn-line, var(--acf-color-warning-border))'
    : 'var(--cx-info-line, var(--acf-color-info-border))';

  const actionBtnStyle = (
    key: 'summary' | 'fork',
    isDisabled = false,
  ): CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    height: 22,
    padding: '0 8px',
    borderRadius: 999,
    border: '1px solid var(--cx-border, var(--acf-color-border))',
    backgroundColor:
      !isDisabled && hoveredBtn === key
        ? 'var(--cx-surface-3, var(--acf-color-neutral-bg))'
        : 'var(--cx-surface, var(--acf-color-surface))',
    color: isDisabled
      ? 'var(--acf-disabled-ink, var(--cx-ink-3))'
      : 'var(--cx-ink, var(--acf-color-text))',
    fontSize: 11,
    fontWeight: 500,
    lineHeight: 1,
    cursor: isDisabled ? 'not-allowed' : 'pointer',
    opacity: isDisabled ? 0.58 : 1,
    whiteSpace: 'nowrap',
    transition: transitionStyle,
  });

  const constraintTooltip =
    preservedConstraints.length > 0 || formattedSavedTokens || formattedTime ? (
      <div style={{ maxWidth: 260, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {formattedSavedTokens ? (
          <div style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>
            {copy.savedTokensLabel(formattedSavedTokens)}
          </div>
        ) : null}
        {formattedTime ? (
          <div style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums', opacity: 0.85 }}>
            {formattedTime}
          </div>
        ) : null}
        {preservedConstraints.slice(0, 4).map((item, idx) => (
          <div
            key={idx}
            style={{
              fontSize: 11,
              lineHeight: 1.4,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            · {item}
          </div>
        ))}
      </div>
    ) : null;

  return (
    <div
      data-testid="context-boundary-divider"
      data-variant={variant}
      data-cut-before-seq={cutBeforeStepSeq ?? undefined}
      data-preserved-constraints={safePreservedCount}
      data-selection-quote-ignore="true"
      className={className}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        margin: '8px 0',
      }}
    >
      {/* Dashed hairline row */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={copy.separatorAria(variant, safePreservedCount)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          width: '100%',
        }}
      >
        <span
          aria-hidden="true"
          style={{
            flex: '1 1 24px',
            minWidth: 16,
            height: 0,
            borderTop: '1px dashed var(--cx-border-strong, var(--acf-color-border-strong))',
          }}
        />

        <div
          style={{
            display: 'inline-flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: '4px 10px',
            borderRadius: 999,
            border: '1px solid var(--cx-border, var(--acf-color-border))',
            backgroundColor: 'var(--cx-surface-2, var(--acf-color-surface-raised))',
            color: 'var(--cx-ink-2, var(--acf-color-text-secondary))',
            fontSize: 11,
            lineHeight: 1.3,
          }}
        >
          <span
            aria-hidden="true"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              color: accentColor,
              fontSize: 12,
            }}
          >
            {isShadowed ? <ScissorOutlined /> : <CompressOutlined />}
          </span>

          <span style={{ fontWeight: 600, color: 'var(--cx-ink, var(--acf-color-text))' }}>
            {isShadowed ? copy.shadowedTitle : copy.compactedTitle}
          </span>

          {typeof foldedStepCount === 'number' && foldedStepCount > 0 ? (
            <span
              data-testid="context-boundary-folded-count"
              style={{
                fontVariantNumeric: 'tabular-nums',
                color: 'var(--cx-ink-3, var(--acf-color-text-tertiary))',
              }}
            >
              · {copy.foldedSteps(foldedStepCount)}
            </span>
          ) : null}

          <Tooltip title={constraintTooltip}>
            <span
              data-testid="context-boundary-constraints-badge"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '1px 7px',
                borderRadius: 999,
                border: `1px solid ${badgeBorder}`,
                backgroundColor: badgeBg,
                color: accentColor,
                fontSize: 11,
                fontWeight: 600,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <PushpinOutlined aria-hidden="true" style={{ fontSize: 10 }} />
              <span>{copy.preservedBadge(safePreservedCount)}</span>
            </span>
          </Tooltip>

          {formattedSavedTokens ? (
            <span
              data-testid="context-boundary-saved-tokens"
              style={{
                fontVariantNumeric: 'tabular-nums',
                color: 'var(--cx-ink-3, var(--acf-color-text-tertiary))',
              }}
            >
              {copy.savedTokensLabel(formattedSavedTokens)}
            </span>
          ) : null}

          {canViewSummary ? (
            <button
              type="button"
              data-testid="context-boundary-view-summary"
              aria-expanded={usesInlineToggle ? inlineExpanded : undefined}
              onClick={handleViewSummaryClick}
              onMouseEnter={() => setHoveredBtn('summary')}
              onMouseLeave={() => setHoveredBtn((prev) => (prev === 'summary' ? null : prev))}
              style={actionBtnStyle('summary')}
            >
              {usesInlineToggle && inlineExpanded ? (
                <EyeInvisibleOutlined aria-hidden="true" style={{ fontSize: 11 }} />
              ) : (
                <EyeOutlined aria-hidden="true" style={{ fontSize: 11 }} />
              )}
              <span>
                {usesInlineToggle && inlineExpanded
                  ? copy.hideSummaryBtn
                  : copy.viewSummaryBtn}
              </span>
            </button>
          ) : null}

          {onForkBeforeCut ? (
            <Tooltip title={copy.forkTooltip(cutBeforeStepSeq ?? null)}>
              <button
                type="button"
                data-testid="context-boundary-fork-before-cut"
                disabled={forkDisabled || forkLoading}
                onClick={handleForkClick}
                onMouseEnter={() => setHoveredBtn('fork')}
                onMouseLeave={() => setHoveredBtn((prev) => (prev === 'fork' ? null : prev))}
                style={actionBtnStyle('fork', forkDisabled || forkLoading)}
              >
                {forkLoading ? (
                  <LoadingOutlined aria-hidden="true" style={{ fontSize: 11 }} />
                ) : (
                  <ForkOutlined aria-hidden="true" style={{ fontSize: 11 }} />
                )}
                <span>{copy.forkBeforeCutBtn}</span>
              </button>
            </Tooltip>
          ) : null}
        </div>

        <span
          aria-hidden="true"
          style={{
            flex: '1 1 24px',
            minWidth: 16,
            height: 0,
            borderTop: '1px dashed var(--cx-border-strong, var(--acf-color-border-strong))',
          }}
        />
      </div>

      {/* Inline collapsible summary panel (used when caller supplies summaryText/constraints without an external modal handler) */}
      {usesInlineToggle && inlineExpanded ? (
        <div
          data-testid="context-boundary-summary-panel"
          style={{
            padding: '10px 12px',
            borderRadius: 'var(--acf-radius-md, 10px)',
            border: '1px dashed var(--cx-border-strong, var(--acf-color-border-strong))',
            backgroundColor: 'var(--cx-surface-2, var(--acf-color-surface-raised))',
            color: 'var(--cx-ink-2, var(--acf-color-text-secondary))',
            fontSize: 12,
            lineHeight: 1.55,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          {summaryText && summaryText.trim().length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  fontSize: 11,
                  fontWeight: 600,
                  color: 'var(--cx-ink, var(--acf-color-text))',
                }}
              >
                <span>{copy.summaryHeading}</span>
                {formattedTime ? (
                  <time
                    style={{
                      fontWeight: 400,
                      fontVariantNumeric: 'tabular-nums',
                      color: 'var(--cx-ink-3, var(--acf-color-text-tertiary))',
                    }}
                  >
                    {formattedTime}
                  </time>
                ) : null}
              </div>
              <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{summaryText}</p>
            </div>
          ) : null}

          {preservedConstraints.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  color: 'var(--cx-ink, var(--acf-color-text))',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {copy.constraintsHeading(preservedConstraints.length)}
              </span>
              <ul style={{ margin: 0, paddingInlineStart: 16, display: 'flex', flexDirection: 'column', gap: 2 }}>
                {preservedConstraints.map((constraint, idx) => (
                  <li key={idx}>{constraint}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

ContextBoundaryDivider.displayName = 'ContextBoundaryDivider';

export default ContextBoundaryDivider;
