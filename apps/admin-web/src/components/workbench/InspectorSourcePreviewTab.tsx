/**
 * Docked non-blocking Source & Artifact Preview tab for WorkbenchInspector.
 *
 * Lets employees inspect cited KB/Web passages (with CJK + Latin safe sentence-overlap
 * highlighting and confidential masking/reveal controls) or session artifacts side-by-side
 * with the conversation without blocking the composer behind a modal backdrop.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Collapse, Image, Modal, Segmented, Spin, Tooltip, Typography } from 'antd';
import {
  BookOutlined,
  CheckOutlined,
  CloseOutlined,
  CodeOutlined,
  CopyOutlined,
  DownloadOutlined,
  ExpandOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  ExportOutlined,
  FileTextOutlined,
  GlobalOutlined,
  LockOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { WorkbenchArtifact, WorkbenchArtifactPreview } from '../../pages/workbench/types-public';
import { formatBytes, parseArtifactUrl } from '../../pages/workbench/format';
import { copyText } from '../../utils/clipboard';
import { sanitizeUrl } from '../../utils/markdown';
import { message } from '../../utils/toast';
import ArtifactRichViewer from '../rich-preview/ArtifactRichViewer';
import type { CitationScoreTier, CitationSourceKind, MarkdownCitationItem } from '../markdown/CitationPill';
import { artifactPreviewErrorLabel } from './statusLabel';

const { Text } = Typography;

export interface InspectorArtifactPreviewState {
  loading: boolean;
  data: WorkbenchArtifactPreview | null;
  error: string | null;
  imageUrl: string | null;
}

export interface InspectorSourcePreviewTabProps {
  activeCitation?: MarkdownCitationItem | null;
  highlightQuery?: string | null;
  artifactTarget?: WorkbenchArtifact | null;
  artifactPreview?: InspectorArtifactPreviewState;
  imageLoadFailed?: boolean;
  onImageLoadFailed?: () => void;
  onDownloadArtifact?: (artifact: WorkbenchArtifact) => void;
  onOpenLiveCanvas?: (artifact: WorkbenchArtifact) => void;
  downloadingArtifact?: boolean;
  onClearCitation?: () => void;
  onClearArtifact?: () => void;
  mode?: 'citation' | 'artifact';
  onModeChange?: (mode: 'citation' | 'artifact') => void;
}

interface HighlightSegment {
  text: string;
  highlighted: boolean;
}

const PREVIEW_STYLE_ID = 'acf-wb-inspector-source-preview-styles';

const PREVIEW_CSS = `
.acf-isp-root { display: flex; flex-direction: column; gap: 10px; }
.acf-isp-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; padding-bottom: 8px; border-bottom: 1px solid var(--cx-border, var(--acf-color-border)); }
.acf-isp-header-main { min-width: 0; flex: 1 1 auto; display: flex; flex-direction: column; gap: 4px; }
.acf-isp-title { margin: 0; font-size: 13px; font-weight: 600; line-height: 1.4; color: var(--cx-ink, var(--acf-color-text)); word-break: break-word; }
.acf-isp-meta { font-size: 11.5px; color: var(--cx-ink-3, var(--acf-color-text-tertiary)); line-height: 1.35; }
.acf-isp-actions { display: inline-flex; align-items: center; gap: 2px; flex-shrink: 0; }
.acf-isp-badges { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.acf-isp-pill { display: inline-flex; align-items: center; gap: 4px; height: 20px; padding: 0 7px; border-radius: 999px; border: 1px solid var(--acf-color-border); font-size: 11px; font-weight: 600; line-height: 1; white-space: nowrap; }
.acf-isp-pill--kb { background: var(--acf-color-info-bg); border-color: var(--acf-color-info-border); color: var(--acf-color-info-text); }
.acf-isp-pill--web { background: var(--acf-color-accent-soft); border-color: var(--acf-color-accent-line); color: var(--acf-color-link); }
.acf-isp-pill--artifact { background: var(--acf-color-neutral-bg); border-color: var(--acf-color-neutral-border); color: var(--acf-color-neutral-text); }
.acf-isp-pill--score-high { background: var(--acf-color-success-bg); border-color: var(--acf-color-success-border); color: var(--acf-color-success-text); }
.acf-isp-pill--score-medium { background: var(--acf-color-info-bg); border-color: var(--acf-color-info-border); color: var(--acf-color-info-text); }
.acf-isp-pill--score-low { background: var(--acf-color-neutral-bg); border-color: var(--acf-color-neutral-border); color: var(--acf-color-neutral-text); }
.acf-isp-pill--confidential { background: var(--acf-color-danger-bg); border-color: var(--acf-color-danger-border); color: var(--acf-color-danger-text); }
.acf-isp-pill--restricted, .acf-isp-pill--internal { background: var(--acf-color-warning-bg); border-color: var(--acf-color-warning-border); color: var(--acf-color-warning-text); }
.acf-isp-pill--match { background: color-mix(in srgb, var(--acf-color-warning) 14%, var(--acf-color-surface)); border-color: color-mix(in srgb, var(--acf-color-warning) 44%, var(--acf-color-border)); color: var(--acf-color-warning-text); }
.acf-isp-banner { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; padding: 8px 10px; border-radius: var(--acf-radius-sm, 6px); border: 1px solid var(--acf-color-danger-border); background: var(--acf-color-danger-bg); color: var(--acf-color-danger-text); font-size: 12px; line-height: 1.45; }
.acf-isp-banner-text { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.acf-isp-passage { padding: 10px 12px; border-radius: var(--acf-radius-sm, 6px); border: 1px solid var(--cx-border, var(--acf-color-border)); background: var(--cx-surface-2, var(--acf-color-surface-raised)); color: var(--cx-ink, var(--acf-color-text)); font-size: 12.5px; line-height: 1.65; white-space: pre-wrap; word-break: break-word; }
.acf-isp-masked-box { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 12px; border-radius: var(--acf-radius-sm, 6px); border: 1px dashed var(--acf-color-danger-border); background: var(--cx-surface-2, var(--acf-color-surface-raised)); color: var(--cx-ink-2, var(--acf-color-text-secondary)); font-size: 12px; line-height: 1.5; }
.acf-inspector-source-mark { background: color-mix(in srgb, var(--acf-color-warning) 24%, transparent); color: inherit; border-bottom: 1.5px solid color-mix(in srgb, var(--acf-color-warning) 64%, transparent); border-radius: 3px; padding: 0 2px; transition-property: background-color, border-color; transition-duration: var(--acf-motion-fast, 165ms); transition-timing-function: var(--acf-ease-out-expo, cubic-bezier(0.16, 1, 0.3, 1)); }
.acf-isp-link { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--acf-color-link); text-decoration: none; width: fit-content; transition-property: color; transition-duration: var(--acf-motion-micro, 130ms); transition-timing-function: var(--acf-ease-out-expo, cubic-bezier(0.16, 1, 0.3, 1)); }
.acf-isp-link:hover { color: var(--acf-color-link-hover); text-decoration: underline; }
.acf-isp-empty { padding: 20px 8px; text-align: center; color: var(--cx-ink-3, var(--acf-color-text-tertiary)); font-size: 12.5px; line-height: 1.5; }
@media (prefers-reduced-motion: reduce) {
  .acf-inspector-source-mark, .acf-isp-link { transition-duration: 0.01ms !important; transition-delay: 0s !important; }
}
`;

function ensurePreviewStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(PREVIEW_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = PREVIEW_STYLE_ID;
  style.textContent = PREVIEW_CSS;
  document.head.appendChild(style);
}

const PREVIEW_UI_FALLBACKS = {
  'workbench.inspector.preview.sourceMode': 'Source',
  'workbench.inspector.preview.artifactMode': 'Artifact',
  'workbench.inspector.preview.empty': 'Select a citation marker or artifact to inspect it side-by-side without leaving the conversation.',
  'workbench.inspector.preview.kb': 'KB',
  'workbench.inspector.preview.web': 'Web',
  'workbench.inspector.preview.artifact': 'Artifact',
  'workbench.inspector.preview.scoreHigh': 'High · {{pct}}%',
  'workbench.inspector.preview.scoreMedium': 'Medium · {{pct}}%',
  'workbench.inspector.preview.scoreLow': 'Low · {{pct}}%',
  'workbench.inspector.preview.sensitivity.confidential': 'Confidential',
  'workbench.inspector.preview.sensitivity.restricted': 'Restricted',
  'workbench.inspector.preview.sensitivity.internal': 'Internal',
  'workbench.inspector.preview.confidentialNotice': 'Confidential source — excerpt masked by default.',
  'workbench.inspector.preview.revealExcerpt': 'Reveal excerpt',
  'workbench.inspector.preview.hideExcerpt': 'Mask excerpt',
  'workbench.inspector.preview.matchedPassages': '{{count}} highlighted',
  'workbench.inspector.preview.copyExcerpt': 'Copy excerpt',
  'workbench.inspector.preview.copied': 'Excerpt copied',
  'workbench.inspector.preview.openSource': 'Open original source',
  'workbench.inspector.preview.expandDialog': 'Open in larger dialog',
  'workbench.inspector.preview.closePreview': 'Close preview',
  'workbench.inspector.preview.partLabel': 'Passage #{{part}}',
} as const;

type PreviewUiKey = keyof typeof PREVIEW_UI_FALLBACKS;

function formatFallback(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, k: string) =>
    vars[k] !== undefined ? String(vars[k]) : `{{${k}}}`,
  );
}

function usePreviewI18n() {
  const { i18n } = useTranslation();
  return useCallback(
    (key: PreviewUiKey, vars?: Record<string, string | number>): string => {
      if (i18n.exists(key)) {
        const resolver = i18n.getFixedT(i18n.language) as unknown as (
          k: string,
          o?: Record<string, string | number>,
        ) => string;
        return String(vars ? resolver(key, vars) : resolver(key));
      }
      return formatFallback(PREVIEW_UI_FALLBACKS[key], vars);
    },
    [i18n],
  );
}

const ENGLISH_STOPWORDS = new Set(
  'the and for are but not you all can was one our out has had his her its with that this from they been have were will into than then them when what which there their would could should about is to of in on at by as or an be it we so if no do'.split(' '),
);

/** Single-char CJK particles (code points) excluded only when isolated. */
const CJK_SINGLE_STOP_CODES = new Set<number>([
  0x7684, 0x4e86, 0x5728, 0x662f, 0x548c, 0x4e0e, 0x4e5f, 0x90fd,
]);

const CJK_TERMINAL_RE = /[\u3002\uff01\uff1f\uff1b]/;
const LATIN_TERMINAL_RE = /[.!?;]/;
const CLOSING_WRAPPER_RE = /["')\]\u201d\u2019\u300d\u300f\u3011\uff09]/;

/** Splits prose into sentences while preserving 100% of original text & whitespace (CJK + Latin). */
function splitSentencesPreserveText(text: string): string[] {
  if (!text) return [];
  const segments: string[] = [];
  let start = 0;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    if (ch === '\n') {
      while (i < text.length && text[i] === '\n') i += 1;
      segments.push(text.slice(start, i));
      start = i;
      continue;
    }

    const next = text[i + 1];
    const isLatinEnd =
      LATIN_TERMINAL_RE.test(ch) &&
      (next === undefined || /\s/.test(next) || CLOSING_WRAPPER_RE.test(next));

    if (CJK_TERMINAL_RE.test(ch) || isLatinEnd) {
      i += 1;
      while (i < text.length && CLOSING_WRAPPER_RE.test(text[i])) i += 1;
      while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i += 1;
      segments.push(text.slice(start, i));
      start = i;
      continue;
    }
    i += 1;
  }

  if (start < text.length) segments.push(text.slice(start));
  return segments;
}

/** Dual-script tokenizer: Latin/alphanumeric words + CJK Ideograph/Kana/Hangul bigrams. */
function tokenizeForOverlap(text: string): Set<string> {
  const lower = text.toLowerCase();
  const tokens = new Set<string>();

  for (const match of lower.matchAll(/[a-z0-9_]{2,}/g)) {
    if (!ENGLISH_STOPWORDS.has(match[0])) tokens.add(match[0]);
  }

  for (const match of lower.matchAll(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g)) {
    const run = match[0];
    if (run.length === 1) {
      if (!CJK_SINGLE_STOP_CODES.has(run.charCodeAt(0))) tokens.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.add(run.slice(i, i + 2));
    }
  }
  return tokens;
}

function buildSentenceHighlights(
  sourceText: string,
  queryText: string | null | undefined,
): HighlightSegment[] {
  const sentences = splitSentencesPreserveText(sourceText);
  if (sentences.length === 0) return [];
  const trimmedQuery = queryText?.trim() ?? '';
  const queryTokens = trimmedQuery ? tokenizeForOverlap(trimmedQuery) : new Set<string>();
  if (queryTokens.size === 0) return sentences.map((text) => ({ text, highlighted: false }));

  let anyHit = false;
  const result = sentences.map((text) => {
    const segTokens = tokenizeForOverlap(text);
    let overlap = 0;
    for (const token of queryTokens) {
      if (segTokens.has(token)) overlap += 1;
    }
    const coverage = overlap / Math.max(1, Math.min(queryTokens.size, segTokens.size));
    const highlighted =
      (queryTokens.size <= 2 && overlap >= 1) ||
      (overlap >= 2 && coverage >= 0.25) ||
      (overlap >= 3 && coverage >= 0.18);
    if (highlighted) anyHit = true;
    return { text, highlighted };
  });

  if (!anyHit && trimmedQuery.length >= 4) {
    const lowerQuery = trimmedQuery.toLowerCase();
    return sentences.map((text) => ({ text, highlighted: text.toLowerCase().includes(lowerQuery) }));
  }
  return result;
}

function resolveCitationSegments(
  citation: MarkdownCitationItem,
  highlightQuery: string | null | undefined,
): { segments: HighlightSegment[]; rawText: string } {
  const rawText = (citation.content || citation.snippet || '').trim();
  if (!rawText) return { segments: [], rawText: '' };

  const effectiveQuery = highlightQuery?.trim() || citation.claimText?.trim() || '';
  if (effectiveQuery) {
    return { segments: buildSentenceHighlights(rawText, effectiveQuery), rawText };
  }

  if (
    citation.content &&
    typeof citation.startOffset === 'number' &&
    typeof citation.endOffset === 'number' &&
    citation.endOffset > citation.startOffset &&
    citation.endOffset <= citation.content.length
  ) {
    const start = Math.max(0, citation.startOffset);
    const end = Math.min(citation.content.length, citation.endOffset);
    const segments: HighlightSegment[] = [];
    if (start > 0) segments.push({ text: citation.content.slice(0, start), highlighted: false });
    if (end > start) segments.push({ text: citation.content.slice(start, end), highlighted: true });
    if (end < citation.content.length) segments.push({ text: citation.content.slice(end), highlighted: false });
    return { segments, rawText: citation.content };
  }

  if (citation.content && citation.snippet) {
    return { segments: buildSentenceHighlights(citation.content, citation.snippet), rawText: citation.content };
  }
  return { segments: [{ text: rawText, highlighted: false }], rawText };
}

function resolveScoreBadge(raw: number | undefined): { pct: number; tier: CitationScoreTier } | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return null;
  const norm = Math.max(0, Math.min(1, raw > 1 && raw <= 100 ? raw / 100 : raw));
  const tier: CitationScoreTier = norm >= 0.8 ? 'high' : norm >= 0.55 ? 'medium' : 'low';
  return { pct: Math.round(norm * 100), tier };
}

function resolveSourceKind(citation: MarkdownCitationItem): CitationSourceKind {
  if (citation.sourceKind) return citation.sourceKind;
  if (citation.url && /^https?:\/\//i.test(citation.url.trim())) return 'web';
  return 'kb';
}

function CitationPreviewPanel({
  citation,
  highlightQuery,
  onClear,
}: {
  citation: MarkdownCitationItem;
  highlightQuery?: string | null;
  onClear?: () => void;
}) {
  const { t } = useTranslation();
  const pt = usePreviewI18n();
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => { setRevealed(false); setCopied(false); }, [citation]);
  useEffect(() => () => { if (timerRef.current !== null) window.clearTimeout(timerRef.current); }, []);

  const sourceKind = resolveSourceKind(citation);
  const scoreBadge = resolveScoreBadge(citation.score);
  const sensitivity = citation.sensitivity;
  const isConfidential = sensitivity === 'confidential';
  const showSensitivity = sensitivity === 'confidential' || sensitivity === 'restricted' || sensitivity === 'internal';
  const safeUrl = citation.url ? sanitizeUrl(citation.url) : null;

  const { segments, rawText } = useMemo(
    () => resolveCitationSegments(citation, highlightQuery),
    [citation, highlightQuery],
  );
  const highlightedCount = useMemo(() => segments.filter((s) => s.highlighted).length, [segments]);

  const handleCopy = async () => {
    if (!rawText || (isConfidential && !revealed)) return;
    const ok = await copyText(rawText);
    if (ok) {
      setCopied(true);
      message.success(pt('workbench.inspector.preview.copied'));
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } else {
      message.error(t('common.copyFailed'));
    }
  };

  const partNum = citation.part ?? citation.ordinal;
  const metaParts: string[] = [partNum !== undefined ? `[${citation.index}#${partNum}]` : `[${citation.index}]`];
  if (citation.section) metaParts.push(citation.section);
  if (partNum !== undefined) metaParts.push(pt('workbench.inspector.preview.partLabel', { part: partNum }));
  if (citation.updatedAt) metaParts.push(citation.updatedAt);

  return (
    <div
      className="acf-isp-root"
      data-testid="workbench-inspector-citation-preview"
      data-source-kind={sourceKind}
      data-sensitivity={sensitivity ?? 'public'}
    >
      <div className="acf-isp-header">
        <div className="acf-isp-header-main">
          <h4 className="acf-isp-title" data-testid="inspector-source-title">{citation.title}</h4>
          <div className="acf-isp-meta">{metaParts.join(' · ')}</div>
        </div>
        <div className="acf-isp-actions">
          {rawText && (!isConfidential || revealed) ? (
            <Tooltip title={pt('workbench.inspector.preview.copyExcerpt')}>
              <Button size="small" type="text" data-testid="inspector-source-copy" aria-label={pt('workbench.inspector.preview.copyExcerpt')} icon={copied ? <CheckOutlined /> : <CopyOutlined />} onClick={() => void handleCopy()} />
            </Tooltip>
          ) : null}
          {onClear ? (
            <Tooltip title={pt('workbench.inspector.preview.closePreview')}>
              <Button size="small" type="text" data-testid="inspector-source-close" aria-label={pt('workbench.inspector.preview.closePreview')} icon={<CloseOutlined />} onClick={onClear} />
            </Tooltip>
          ) : null}
        </div>
      </div>

      <div className="acf-isp-badges">
        <span className={`acf-isp-pill acf-isp-pill--${sourceKind}`}>
          {sourceKind === 'web' ? <GlobalOutlined aria-hidden="true" /> : sourceKind === 'artifact' ? <FileTextOutlined aria-hidden="true" /> : <BookOutlined aria-hidden="true" />}
          <span>{sourceKind === 'web' ? pt('workbench.inspector.preview.web') : sourceKind === 'artifact' ? pt('workbench.inspector.preview.artifact') : pt('workbench.inspector.preview.kb')}</span>
        </span>
        {scoreBadge ? (
          <span className={`acf-isp-pill acf-isp-pill--score-${scoreBadge.tier}`}>
            {pt(scoreBadge.tier === 'high' ? 'workbench.inspector.preview.scoreHigh' : scoreBadge.tier === 'medium' ? 'workbench.inspector.preview.scoreMedium' : 'workbench.inspector.preview.scoreLow', { pct: scoreBadge.pct })}
          </span>
        ) : null}
        {showSensitivity ? (
          <span className={`acf-isp-pill acf-isp-pill--${sensitivity}`}>
            {isConfidential ? <LockOutlined aria-hidden="true" /> : <SafetyCertificateOutlined aria-hidden="true" />}
            <span>{sensitivity === 'confidential' ? pt('workbench.inspector.preview.sensitivity.confidential') : sensitivity === 'restricted' ? pt('workbench.inspector.preview.sensitivity.restricted') : pt('workbench.inspector.preview.sensitivity.internal')}</span>
          </span>
        ) : null}
        {highlightedCount > 0 && (!isConfidential || revealed) ? (
          <span className="acf-isp-pill acf-isp-pill--match" data-testid="inspector-source-highlight-count">
            {pt('workbench.inspector.preview.matchedPassages', { count: highlightedCount })}
          </span>
        ) : null}
      </div>

      {isConfidential ? (
        <div className="acf-isp-banner" data-testid="inspector-source-sensitivity-banner">
          <span className="acf-isp-banner-text">
            <LockOutlined aria-hidden="true" />
            <span>{pt('workbench.inspector.preview.confidentialNotice')}</span>
          </span>
          <Button size="small" type="default" data-testid="inspector-source-reveal-btn" icon={revealed ? <EyeInvisibleOutlined /> : <EyeOutlined />} onClick={() => setRevealed((v) => !v)}>
            {revealed ? pt('workbench.inspector.preview.hideExcerpt') : pt('workbench.inspector.preview.revealExcerpt')}
          </Button>
        </div>
      ) : null}

      {isConfidential && !revealed ? (
        <div className="acf-isp-masked-box" data-testid="inspector-source-confidential-mask">
          <span>{pt('workbench.inspector.preview.confidentialNotice')}</span>
        </div>
      ) : segments.length > 0 ? (
        <div className="acf-isp-passage" data-testid="inspector-source-passage">
          {segments.map((seg, idx) =>
            seg.highlighted ? (
              <mark key={idx} className="acf-inspector-source-mark" data-testid="inspector-source-highlight">{seg.text}</mark>
            ) : (
              <span key={idx}>{seg.text}</span>
            ),
          )}
        </div>
      ) : null}

      {safeUrl ? (
        <a className="acf-isp-link" href={safeUrl} target="_blank" rel="noopener noreferrer" data-testid="inspector-source-external-link">
          <span>{pt('workbench.inspector.preview.openSource')}</span>
          <ExportOutlined aria-hidden="true" />
        </a>
      ) : null}
    </div>
  );
}

function ArtifactPreviewBody({
  artifact,
  preview,
  imageLoadFailed,
  onImageLoadFailed,
  onDownload,
  downloading,
  maxHeight,
}: {
  artifact: WorkbenchArtifact;
  preview: InspectorArtifactPreviewState;
  imageLoadFailed: boolean;
  onImageLoadFailed?: () => void;
  onDownload?: (artifact: WorkbenchArtifact) => void;
  downloading?: boolean;
  maxHeight: number;
}) {
  const { t } = useTranslation();
  const canDownload = Boolean(onDownload && parseArtifactUrl(artifact));

  return (
    <>
      {preview.loading ? <div className="cxwb-preview-loading"><Spin /></div> : null}
      {preview.error ? (
        <div className="cxwb-fact-list">
          <Alert type="error" showIcon title={artifactPreviewErrorLabel(t, preview.error)} />
          <Collapse
            ghost
            size="small"
            items={[{
              key: 'artifact-error-detail',
              label: <Text type="secondary" className="cxwb-artifact-meta">{t('statusLabel.technicalDetails')}</Text>,
              children: <pre className="cxwb-code">{preview.error}</pre>,
            }]}
          />
        </div>
      ) : null}
      {preview.data ? (
        preview.data.kind === 'text' ? (
          <ArtifactRichViewer
            name={artifact.name || preview.data.name}
            mimeType={preview.data.mimeType}
            kind={preview.data.kind}
            content={preview.data.content}
            size={preview.data.size}
            truncated={preview.data.truncated}
            maxHeight={maxHeight}
            onDownload={canDownload ? () => onDownload?.(artifact) : undefined}
            downloading={downloading}
          />
        ) : preview.data.kind === 'image' && preview.imageUrl ? (
          imageLoadFailed ? (
            <Alert type="error" showIcon title={t('statusLabel.artifact.failed')} />
          ) : (
            <Image src={preview.imageUrl} alt={artifact.name} className="cxwb-preview-image" onError={onImageLoadFailed} />
          )
        ) : (
          <Alert type="info" showIcon title={t('workbench.artifact.binary')} />
        )
      ) : null}
    </>
  );
}

function ArtifactPreviewPanel({
  artifact,
  preview,
  imageLoadFailed,
  onImageLoadFailed,
  onDownload,
  onOpenLiveCanvas,
  downloading,
  onClear,
}: {
  artifact: WorkbenchArtifact;
  preview: InspectorArtifactPreviewState;
  imageLoadFailed: boolean;
  onImageLoadFailed?: () => void;
  onDownload?: (artifact: WorkbenchArtifact) => void;
  onOpenLiveCanvas?: (artifact: WorkbenchArtifact) => void;
  downloading?: boolean;
  onClear?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const canvasLabel = isEn ? 'Live Canvas' : '实时画布';
  const pt = usePreviewI18n();
  const [modalOpen, setModalOpen] = useState(false);
  const canDownload = Boolean(onDownload && parseArtifactUrl(artifact));

  useEffect(() => { setModalOpen(false); }, [artifact]);

  return (
    <div className="acf-isp-root" data-testid="workbench-inspector-artifact-preview">
      <div className="acf-isp-header">
        <div className="acf-isp-header-main">
          <h4 className="acf-isp-title" data-testid="inspector-preview-artifact-name">{artifact.name}</h4>
          {preview.data ? (
            <div className="acf-isp-meta">
              {preview.data.mimeType} · {formatBytes(preview.data.size)}
              {preview.data.truncated ? ` · ${t('workbench.artifact.truncated')}` : ''}
            </div>
          ) : null}
        </div>
        <div className="acf-isp-actions">
          {canDownload ? (
            <Tooltip title={t('workbench.artifact.download')}>
              <Button size="small" type="text" loading={downloading} aria-label={t('workbench.artifact.download')} icon={<DownloadOutlined />} onClick={() => onDownload?.(artifact)} />
            </Tooltip>
          ) : null}
          {onOpenLiveCanvas && preview.data?.kind === 'text' ? (
            <Tooltip title={canvasLabel}>
              <Button
                size="small"
                type="text"
                data-testid="inspector-artifact-live-canvas-btn"
                aria-label={canvasLabel}
                icon={<CodeOutlined />}
                onClick={() => onOpenLiveCanvas(artifact)}
              />
            </Tooltip>
          ) : null}
          <Tooltip title={pt('workbench.inspector.preview.expandDialog')}>
            <Button size="small" type="text" data-testid="workbench-inspector-preview-popout" aria-label={pt('workbench.inspector.preview.expandDialog')} icon={<ExpandOutlined />} onClick={() => setModalOpen(true)} />
          </Tooltip>
          {onClear ? (
            <Tooltip title={pt('workbench.inspector.preview.closePreview')}>
              <Button size="small" type="text" data-testid="inspector-artifact-preview-close" aria-label={pt('workbench.inspector.preview.closePreview')} icon={<CloseOutlined />} onClick={onClear} />
            </Tooltip>
          ) : null}
        </div>
      </div>

      <ArtifactPreviewBody artifact={artifact} preview={preview} imageLoadFailed={imageLoadFailed} onImageLoadFailed={onImageLoadFailed} onDownload={onDownload} downloading={downloading} maxHeight={420} />

      <Modal open={modalOpen} onCancel={() => setModalOpen(false)} title={artifact.name || t('workbench.artifact.preview')} footer={null} width={840} destroyOnHidden>
        <ArtifactPreviewBody artifact={artifact} preview={preview} imageLoadFailed={imageLoadFailed} onImageLoadFailed={onImageLoadFailed} onDownload={onDownload} downloading={downloading} maxHeight={520} />
      </Modal>
    </div>
  );
}

function InspectorSourcePreviewTabImpl({
  activeCitation = null,
  highlightQuery = null,
  artifactTarget = null,
  artifactPreview,
  imageLoadFailed = false,
  onImageLoadFailed,
  onDownloadArtifact,
  onOpenLiveCanvas,
  downloadingArtifact = false,
  onClearCitation,
  onClearArtifact,
  mode,
  onModeChange,
}: InspectorSourcePreviewTabProps) {
  const pt = usePreviewI18n();
  useEffect(() => { ensurePreviewStyles(); }, []);

  const hasCitation = Boolean(activeCitation);
  const hasArtifact = Boolean(artifactTarget && artifactPreview);
  const resolvedMode: 'citation' | 'artifact' =
    hasCitation && hasArtifact ? (mode ?? 'citation') : hasCitation ? 'citation' : 'artifact';

  return (
    <div className="cxwb-inspector-scroll" data-testid="workbench-inspector-preview">
      {hasCitation && hasArtifact ? (
        <div style={{ marginBottom: 10 }}>
          <Segmented
            size="small"
            block
            value={resolvedMode}
            onChange={(value) => onModeChange?.(value as 'citation' | 'artifact')}
            options={[
              { label: pt('workbench.inspector.preview.sourceMode'), value: 'citation' },
              { label: pt('workbench.inspector.preview.artifactMode'), value: 'artifact' },
            ]}
          />
        </div>
      ) : null}

      {resolvedMode === 'citation' && activeCitation ? (
        <CitationPreviewPanel citation={activeCitation} highlightQuery={highlightQuery} onClear={onClearCitation} />
      ) : resolvedMode === 'artifact' && artifactTarget && artifactPreview ? (
        <ArtifactPreviewPanel
          artifact={artifactTarget}
          preview={artifactPreview}
          imageLoadFailed={imageLoadFailed}
          onImageLoadFailed={onImageLoadFailed}
          onDownload={onDownloadArtifact}
          onOpenLiveCanvas={onOpenLiveCanvas}
          downloading={downloadingArtifact}
          onClear={onClearArtifact}
        />
      ) : (
        <div className="acf-isp-empty" data-testid="workbench-inspector-preview-empty">
          {pt('workbench.inspector.preview.empty')}
        </div>
      )}
    </div>
  );
}

const InspectorSourcePreviewTab = memo(InspectorSourcePreviewTabImpl);
InspectorSourcePreviewTab.displayName = 'InspectorSourcePreviewTab';

export default InspectorSourcePreviewTab;
