/**
 * Inline RAG / Web citation superscript pill (`[1]` / `[1#2]`) with a lightweight
 * hover Popover preview (source title, KB/Web/Artifact badge, relevance score tier,
 * sensitivity warning pill with automatic snippet masking for `confidential` sources,
 * and click callback to open docked inspection).
 */
import { memo, useCallback, useEffect, useState, type MouseEvent } from 'react';
import { Popover } from 'antd';
import {
  BookOutlined,
  ExportOutlined,
  FileTextOutlined,
  GlobalOutlined,
  LockOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { sanitizeUrl } from '../../utils/markdown';

export type CitationSourceKind = 'kb' | 'web' | 'artifact';

export type CitationSensitivity = 'public' | 'internal' | 'confidential' | 'restricted';

export type CitationScoreTier = 'high' | 'medium' | 'low';

export interface MarkdownCitationItem {
  /** 1-based citation number matching `[n]` or `[n#p]` in Markdown prose. */
  index: number;
  /** Optional paragraph / chunk / part number for `[n#p]` markers. */
  part?: number;
  /** Display title of the cited source. */
  title: string;
  /** Source origin badge (`kb` | `web` | `artifact`). */
  sourceKind?: CitationSourceKind;
  /** Relevance score in `[0, 1]` (values in `(1, 100]` are normalized to `[0, 1]`). */
  score?: number;
  /** Data sensitivity level; `'confidential'` masks preview snippet on hover. */
  sensitivity?: CitationSensitivity;
  /** Short excerpt for hover preview and fallback inspection. */
  snippet?: string;
  /** Optional full/surrounding context text for docked inspector highlight preview. */
  content?: string;
  /** Optional claim/query text for sentence-overlap highlight. */
  claimText?: string;
  /** Optional KB document/chunk anchors (compatible with KbRetrievalCitation). */
  docId?: string;
  chunkId?: string;
  ordinal?: number;
  startOffset?: number;
  endOffset?: number;
  /** Optional external link URL (filtered through `sanitizeUrl`). */
  url?: string;
  /** Optional human-readable section or path label. */
  section?: string;
  /** Optional timestamp string for freshness context. */
  updatedAt?: string;
}

export interface CitationPillProps {
  citation: MarkdownCitationItem;
  /** Optional part number parsed from `[n#p]`. */
  part?: number;
  /** Optional explicit pill text override (e.g. `[1]` or `[1#2]`). */
  label?: string;
  /** Click callback (e.g. dock citation inside WorkbenchInspector). */
  onSelect?: (citation: MarkdownCitationItem) => void;
}

const CITATION_STYLE_ID = 'acf-md-citation-pill-styles';

const CITATION_PILL_CSS = `
.acf-cite-sup {
  display: inline;
  font-size: 0.78em;
  line-height: 0;
  vertical-align: super;
  margin-inline: 1px 2px;
}

.acf-cite-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 16px;
  padding: 0 5px;
  border: 1px solid var(--acf-color-accent-line, #bfd5f7);
  border-radius: 999px;
  background: var(--acf-color-accent-soft, #eaf2ff);
  color: var(--acf-color-info-text, var(--acf-color-link));
  font-family: var(--acf-font-family-mono);
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  letter-spacing: -0.01em;
  cursor: pointer;
  vertical-align: baseline;
  user-select: none;
  transition-property: background-color, border-color, color, transform, box-shadow;
  transition-duration: var(--acf-motion-micro, 130ms);
  transition-timing-function: var(--acf-ease-out-expo, cubic-bezier(0.16, 1, 0.3, 1));
}

.acf-cite-pill:hover {
  background: var(--acf-color-info-bg);
  border-color: var(--acf-color-info);
  color: var(--acf-color-info-text, var(--acf-color-link));
  transform: translateY(-1px);
  box-shadow: 0 2px 6px -2px color-mix(in srgb, var(--acf-color-info) 36%, transparent);
}

.acf-cite-pill:active {
  transform: translateY(0) scale(0.95);
}

.acf-cite-pill:focus-visible {
  outline: 2px solid var(--acf-color-focus-ring);
  outline-offset: 1px;
}

.acf-cite-pill[data-sensitivity='confidential'] {
  background: var(--acf-color-danger-bg);
  border-color: var(--acf-color-danger-border);
  color: var(--acf-color-danger-text);
}

.acf-cite-pill[data-sensitivity='confidential']:hover {
  border-color: var(--acf-color-danger);
  box-shadow: 0 2px 6px -2px color-mix(in srgb, var(--acf-color-danger) 36%, transparent);
}

.acf-cite-pill[data-sensitivity='restricted'] {
  background: var(--acf-color-warning-bg);
  border-color: var(--acf-color-warning-border);
  color: var(--acf-color-warning-text);
}

.acf-cite-pop {
  max-width: 312px;
  min-width: 220px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: var(--acf-color-text);
}

.acf-cite-pop-badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.acf-cite-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid var(--acf-color-border);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
}

.acf-cite-badge--kb {
  background: var(--acf-color-info-bg);
  border-color: var(--acf-color-info-border);
  color: var(--acf-color-info-text);
}

.acf-cite-badge--web {
  background: var(--acf-color-accent-soft);
  border-color: var(--acf-color-accent-line);
  color: var(--acf-color-link);
}

.acf-cite-badge--artifact {
  background: var(--acf-color-neutral-bg);
  border-color: var(--acf-color-neutral-border);
  color: var(--acf-color-neutral-text);
}

.acf-cite-badge--score-high {
  background: var(--acf-color-success-bg);
  border-color: var(--acf-color-success-border);
  color: var(--acf-color-success-text);
}

.acf-cite-badge--score-medium {
  background: var(--acf-color-info-bg);
  border-color: var(--acf-color-info-border);
  color: var(--acf-color-info-text);
}

.acf-cite-badge--score-low {
  background: var(--acf-color-neutral-bg);
  border-color: var(--acf-color-neutral-border);
  color: var(--acf-color-neutral-text);
}

.acf-cite-badge--confidential {
  background: var(--acf-color-danger-bg);
  border-color: var(--acf-color-danger-border);
  color: var(--acf-color-danger-text);
}

.acf-cite-badge--restricted,
.acf-cite-badge--internal {
  background: var(--acf-color-warning-bg);
  border-color: var(--acf-color-warning-border);
  color: var(--acf-color-warning-text);
}

.acf-cite-pop-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--acf-color-text);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.acf-cite-pop-meta {
  font-size: 11px;
  color: var(--acf-color-text-tertiary);
  line-height: 1.3;
}

.acf-cite-pop-snippet {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--acf-color-text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.acf-cite-pop-masked {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 7px 9px;
  border-radius: var(--acf-radius-sm, 6px);
  border: 1px dashed var(--acf-color-danger-border);
  background: var(--acf-color-danger-bg);
  color: var(--acf-color-danger-text);
  font-size: 11.5px;
  line-height: 1.45;
}

.acf-cite-pop-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--acf-color-border);
  font-size: 11.5px;
}

.acf-cite-pop-action {
  appearance: none;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--acf-color-link);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  transition-property: color, opacity;
  transition-duration: var(--acf-motion-micro, 130ms);
  transition-timing-function: var(--acf-ease-out-expo, cubic-bezier(0.16, 1, 0.3, 1));
}

.acf-cite-pop-action:hover {
  color: var(--acf-color-link-hover);
  text-decoration: underline;
}

.acf-cite-pop-action:focus-visible {
  outline: 2px solid var(--acf-color-focus-ring);
  outline-offset: 2px;
  border-radius: 3px;
}

.acf-cite-pop-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--acf-color-text-secondary);
  text-decoration: none;
  transition-property: color;
  transition-duration: var(--acf-motion-micro, 130ms);
  transition-timing-function: var(--acf-ease-out-expo, cubic-bezier(0.16, 1, 0.3, 1));
}

.acf-cite-pop-link:hover {
  color: var(--acf-color-link);
}

@media (prefers-reduced-motion: reduce) {
  .acf-cite-pill,
  .acf-cite-pop-action,
  .acf-cite-pop-link {
    transition-duration: 0.01ms !important;
    transition-delay: 0s !important;
  }

  .acf-cite-pill:hover,
  .acf-cite-pill:active {
    transform: none !important;
  }
}
`;

function ensureCitationStyles(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(CITATION_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = CITATION_STYLE_ID;
  style.textContent = CITATION_PILL_CSS;
  document.head.appendChild(style);
}

const CITATION_UI_FALLBACKS = {
  'markdown.citation.kb': 'KB',
  'markdown.citation.web': 'Web',
  'markdown.citation.artifact': 'Artifact',
  'markdown.citation.scoreHigh': 'High · {{pct}}%',
  'markdown.citation.scoreMedium': 'Medium · {{pct}}%',
  'markdown.citation.scoreLow': 'Low · {{pct}}%',
  'markdown.citation.sensitivity.confidential': 'Confidential',
  'markdown.citation.sensitivity.restricted': 'Restricted',
  'markdown.citation.sensitivity.internal': 'Internal',
  'markdown.citation.maskedHint':
    'Preview masked for confidential source. Click to inspect in panel.',
  'markdown.citation.inspectSource': 'Inspect source',
  'markdown.citation.openLink': 'Open',
  'markdown.citation.partLabel': 'Passage #{{part}}',
  'markdown.citation.ariaLabel': 'Citation {{label}}: {{title}}',
} as const;

type CitationUiKey = keyof typeof CITATION_UI_FALLBACKS;

function formatFallback(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, k: string) =>
    vars[k] !== undefined ? String(vars[k]) : `{{${k}}}`,
  );
}

function useCitationI18n() {
  const { i18n } = useTranslation();

  return useCallback(
    (key: CitationUiKey, vars?: Record<string, string | number>): string => {
      if (i18n.exists(key)) {
        const resolver = i18n.getFixedT(i18n.language) as unknown as (
          k: string,
          o?: Record<string, string | number>,
        ) => string;
        return String(vars ? resolver(key, vars) : resolver(key));
      }
      return formatFallback(CITATION_UI_FALLBACKS[key], vars);
    },
    [i18n],
  );
}

function normalizeScore(raw: number | undefined): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return null;
  const scaled = raw > 1 && raw <= 100 ? raw / 100 : raw;
  return Math.max(0, Math.min(1, scaled));
}

function resolveScoreTier(score: number): CitationScoreTier {
  if (score >= 0.8) return 'high';
  if (score >= 0.55) return 'medium';
  return 'low';
}

function resolveSourceKind(citation: MarkdownCitationItem): CitationSourceKind {
  if (citation.sourceKind) return citation.sourceKind;
  if (citation.url && /^https?:\/\//i.test(citation.url.trim())) return 'web';
  return 'kb';
}

function clipSnippet(text: string, maxLen = 220): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen).trimEnd()}…`;
}

function CitationPillImpl({ citation, part, label, onSelect }: CitationPillProps) {
  const ct = useCitationI18n();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    ensureCitationStyles();
  }, []);

  const effectivePart = part ?? citation.part;
  const pillLabel =
    label ?? (effectivePart !== undefined ? `[${citation.index}#${effectivePart}]` : `[${citation.index}]`);
  const sourceKind = resolveSourceKind(citation);
  const score = normalizeScore(citation.score);
  const scoreTier = score !== null ? resolveScoreTier(score) : null;
  const sensitivity = citation.sensitivity;
  const isConfidential = sensitivity === 'confidential';
  const showSensitivityPill =
    sensitivity === 'confidential' || sensitivity === 'restricted' || sensitivity === 'internal';
  const safeUrl = citation.url ? sanitizeUrl(citation.url) : null;

  const sourceBadgeLabel =
    sourceKind === 'web'
      ? ct('markdown.citation.web')
      : sourceKind === 'artifact'
        ? ct('markdown.citation.artifact')
        : ct('markdown.citation.kb');

  const scoreBadgeLabel =
    score !== null && scoreTier
      ? ct(
          scoreTier === 'high'
            ? 'markdown.citation.scoreHigh'
            : scoreTier === 'medium'
              ? 'markdown.citation.scoreMedium'
              : 'markdown.citation.scoreLow',
          { pct: Math.round(score * 100) },
        )
      : null;

  const sensitivityLabel =
    sensitivity === 'confidential'
      ? ct('markdown.citation.sensitivity.confidential')
      : sensitivity === 'restricted'
        ? ct('markdown.citation.sensitivity.restricted')
        : sensitivity === 'internal'
          ? ct('markdown.citation.sensitivity.internal')
          : null;

  const handleSelect = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    setOpen(false);
    onSelect?.(citation);
  };

  const metaParts: string[] = [];
  if (citation.section) metaParts.push(citation.section);
  if (effectivePart !== undefined) {
    metaParts.push(ct('markdown.citation.partLabel', { part: effectivePart }));
  } else if (typeof citation.ordinal === 'number') {
    metaParts.push(ct('markdown.citation.partLabel', { part: citation.ordinal }));
  }

  const popoverContent = (
    <div
      className="acf-cite-pop"
      data-testid="markdown-citation-popover"
      data-source-kind={sourceKind}
      data-sensitivity={sensitivity ?? 'public'}
    >
      <div className="acf-cite-pop-badges">
        <span
          className={`acf-cite-badge acf-cite-badge--${sourceKind}`}
          data-testid="citation-source-badge"
          data-source-kind={sourceKind}
        >
          {sourceKind === 'web' ? (
            <GlobalOutlined aria-hidden="true" />
          ) : sourceKind === 'artifact' ? (
            <FileTextOutlined aria-hidden="true" />
          ) : (
            <BookOutlined aria-hidden="true" />
          )}
          <span>{sourceBadgeLabel}</span>
        </span>

        {scoreBadgeLabel && scoreTier ? (
          <span
            className={`acf-cite-badge acf-cite-badge--score-${scoreTier}`}
            data-testid="citation-score-badge"
            data-score-tier={scoreTier}
          >
            {scoreBadgeLabel}
          </span>
        ) : null}

        {showSensitivityPill && sensitivityLabel ? (
          <span
            className={`acf-cite-badge acf-cite-badge--${sensitivity}`}
            data-testid="citation-sensitivity-pill"
            data-sensitivity={sensitivity}
          >
            {isConfidential ? (
              <LockOutlined aria-hidden="true" />
            ) : (
              <SafetyCertificateOutlined aria-hidden="true" />
            )}
            <span>{sensitivityLabel}</span>
          </span>
        ) : null}
      </div>

      <div>
        <p className="acf-cite-pop-title" data-testid="citation-popover-title">
          {citation.title}
        </p>
        {metaParts.length > 0 ? (
          <div className="acf-cite-pop-meta">{metaParts.join(' · ')}</div>
        ) : null}
      </div>

      {isConfidential ? (
        <div
          className="acf-cite-pop-masked"
          data-testid="citation-snippet-masked"
          role="note"
        >
          <LockOutlined aria-hidden="true" style={{ marginTop: 2, flexShrink: 0 }} />
          <span>{ct('markdown.citation.maskedHint')}</span>
        </div>
      ) : citation.snippet ? (
        <p className="acf-cite-pop-snippet" data-testid="citation-popover-snippet">
          {clipSnippet(citation.snippet)}
        </p>
      ) : null}

      {onSelect || safeUrl ? (
        <div className="acf-cite-pop-footer">
          {onSelect ? (
            <button
              type="button"
              className="acf-cite-pop-action"
              data-testid="citation-popover-inspect-btn"
              onClick={handleSelect}
            >
              {ct('markdown.citation.inspectSource')}
              <span aria-hidden="true"> →</span>
            </button>
          ) : (
            <span />
          )}
          {safeUrl ? (
            <a
              className="acf-cite-pop-link"
              href={safeUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="citation-popover-external-link"
              onClick={(event) => event.stopPropagation()}
            >
              <span>{ct('markdown.citation.openLink')}</span>
              <ExportOutlined aria-hidden="true" />
            </a>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  return (
    <sup className="acf-cite-sup">
      <Popover
        content={popoverContent}
        trigger={['hover', 'focus']}
        placement="top"
        mouseEnterDelay={0.14}
        mouseLeaveDelay={0.1}
        open={open}
        onOpenChange={setOpen}
        destroyOnHidden
      >
        <button
          type="button"
          className="acf-cite-pill"
          data-testid="markdown-citation-pill"
          data-citation-index={citation.index}
          data-citation-part={effectivePart !== undefined ? String(effectivePart) : undefined}
          data-source-kind={sourceKind}
          data-sensitivity={sensitivity ?? 'public'}
          aria-label={ct('markdown.citation.ariaLabel', {
            label: pillLabel,
            title: citation.title,
          })}
          onClick={handleSelect}
        >
          {pillLabel}
        </button>
      </Popover>
    </sup>
  );
}

const CitationPill = memo(CitationPillImpl);
CitationPill.displayName = 'CitationPill';

export default CitationPill;
