/**
 * Attachment Token Weight Chip (inspired by R8 #5).
 *
 * Renders an attached file or pasted context snippet with:
 * - Pure `estimateAttachmentTokens(bytesOrText, mimeType)` estimator;
 * - Compact token weight badge (`schema.sql · ~4.2k tok`, `tabular-nums`);
 * - Context-budget color tier (`ok` | `warn` | `heavy`) backed by `--acf-*` tokens;
 * - Warning tooltip when exceeding budget threshold;
 * - Accessible removable button and optional preview click action.
 */
import { memo, useMemo } from 'react';
import { Tooltip } from 'antd';
import {
  CloseOutlined,
  CodeOutlined,
  ExclamationCircleOutlined,
  FileExcelOutlined,
  FileImageOutlined,
  FileMarkdownOutlined,
  FileOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { groupDigits } from '../../utils/number-format';
import './workbench-streaming-power.css';

export type AttachmentWeightTier = 'ok' | 'warn' | 'heavy';

export const DEFAULT_ATTACHMENT_WARN_TOKENS = 4_000;
export const DEFAULT_ATTACHMENT_HEAVY_TOKENS = 16_000;
export const DEFAULT_ATTACHMENT_WARN_RATIO = 0.1;
export const DEFAULT_ATTACHMENT_HEAVY_RATIO = 0.25;

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/g;

const DENSE_CODE_MIME_HINTS = [
  'json',
  'javascript',
  'typescript',
  'ecmascript',
  'sql',
  'xml',
  'html',
  'css',
  'csv',
  'tsv',
  'yaml',
  'yml',
  'toml',
  'python',
  'java',
  'rust',
  'go',
  'sh',
  'shell',
  'diff',
];

function isDenseCodeMime(mime: string): boolean {
  return DENSE_CODE_MIME_HINTS.some((hint) => mime.includes(hint));
}

function isOfficeArchiveMime(mime: string): boolean {
  return (
    mime.includes('wordprocessingml') ||
    mime.includes('spreadsheetml') ||
    mime.includes('presentationml') ||
    mime.includes('msword') ||
    mime.includes('ms-excel') ||
    mime.includes('ms-powerpoint') ||
    mime.includes('opendocument')
  );
}

/**
 * Pure heuristic token estimator for file attachments and pasted text snippets.
 *
 * - For `string` input: weights CJK characters (~1.2 chars/token) separately from
 *   Latin/code characters (~3.2 chars/token for code/structured MIME types, ~4.0 for prose).
 * - For `number` (byte length) input: accounts for image vision tiling, PDF/Office
 *   compression overhead, code/structured density, and UTF-8 plain text.
 */
export function estimateAttachmentTokens(
  bytesOrText: number | string,
  mimeType?: string | null,
): number {
  const mime = (mimeType ?? '').trim().toLowerCase();

  if (typeof bytesOrText === 'string') {
    if (!bytesOrText.trim()) return 0;
    const cjkMatches = bytesOrText.match(CJK_CHAR_RE);
    const cjkCount = cjkMatches ? cjkMatches.length : 0;
    const otherCount = Math.max(0, bytesOrText.length - cjkCount);
    const charsPerToken = isDenseCodeMime(mime) ? 3.2 : 4.0;
    const est = cjkCount / 1.2 + otherCount / charsPerToken;
    return Math.max(1, Math.round(est));
  }

  if (typeof bytesOrText !== 'number' || !Number.isFinite(bytesOrText) || bytesOrText <= 0) {
    return 0;
  }

  // Vision models tile images into bounded token grids rather than raw byte ratios.
  if (mime.startsWith('image/')) {
    return Math.min(4_096, Math.max(256, Math.round(256 + (bytesOrText / 1024) * 1.6)));
  }

  if (mime === 'application/pdf' || mime.endsWith('/pdf')) {
    return Math.max(1, Math.round(bytesOrText / 9));
  }

  if (isOfficeArchiveMime(mime)) {
    return Math.max(1, Math.round(bytesOrText / 6));
  }

  if (isDenseCodeMime(mime)) {
    return Math.max(1, Math.round(bytesOrText / 3.3));
  }

  return Math.max(1, Math.round(bytesOrText / 4));
}

/** Format token count as a compact weight label (e.g. `~420 tok`, `~4.2k tok`, `~1.2M tok`). */
export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0 tok';
  const rounded = Math.round(tokens);
  if (rounded < 1_000) {
    return `~${rounded} tok`;
  }
  if (rounded < 100_000) {
    const k = (rounded / 1_000).toFixed(1).replace(/\.0$/, '');
    return `~${k}k tok`;
  }
  if (rounded < 1_000_000) {
    return `~${Math.round(rounded / 1_000)}k tok`;
  }
  const m = (rounded / 1_000_000).toFixed(1).replace(/\.0$/, '');
  return `~${m}M tok`;
}

export interface AttachmentWeightTierOptions {
  contextBudgetTokens?: number | null;
  warnTokens?: number;
  heavyTokens?: number;
  warnRatio?: number;
  heavyRatio?: number;
}

/** Classify estimated tokens against absolute or context-window-relative thresholds. */
export function resolveAttachmentWeightTier(
  tokens: number,
  options: AttachmentWeightTierOptions = {},
): AttachmentWeightTier {
  if (!Number.isFinite(tokens) || tokens <= 0) return 'ok';

  const hasBudget =
    typeof options.contextBudgetTokens === 'number' &&
    Number.isFinite(options.contextBudgetTokens) &&
    options.contextBudgetTokens > 0;

  const heavyThreshold =
    options.heavyTokens ??
    (hasBudget
      ? Math.max(1, Math.round((options.contextBudgetTokens as number) * (options.heavyRatio ?? DEFAULT_ATTACHMENT_HEAVY_RATIO)))
      : DEFAULT_ATTACHMENT_HEAVY_TOKENS);

  const warnThreshold =
    options.warnTokens ??
    (hasBudget
      ? Math.max(1, Math.round((options.contextBudgetTokens as number) * (options.warnRatio ?? DEFAULT_ATTACHMENT_WARN_RATIO)))
      : DEFAULT_ATTACHMENT_WARN_TOKENS);

  if (tokens >= heavyThreshold) return 'heavy';
  if (tokens >= warnThreshold) return 'warn';
  return 'ok';
}

export interface AttachmentWeightChipProps {
  /** Filename or short snippet label (e.g. `schema.sql`). */
  name: string;
  /** Byte size or raw text content used when `estimatedTokens` is not explicitly passed. */
  bytesOrText?: number | string;
  /** Optional MIME type (e.g. `application/sql`, `text/csv`, `image/png`). */
  mimeType?: string | null;
  /** Optional precomputed token count override. */
  estimatedTokens?: number | null;
  /** Optional context window budget in tokens for share percentage & threshold scaling. */
  contextBudgetTokens?: number | null;
  /** Explicit warning threshold in tokens (overrides default / ratio). */
  warnTokens?: number;
  /** Explicit heavy threshold in tokens (overrides default / ratio). */
  heavyTokens?: number;
  /** Custom warning tooltip text when tier is `warn` or `heavy`. */
  warningText?: string;
  /** Called when clicking the remove (×) button. Omit to hide remove affordance. */
  onRemove?: () => void;
  /** Optional click handler on the chip label (e.g. open attachment preview). */
  onClick?: () => void;
  /** Disable interactive actions. */
  disabled?: boolean;
  /** Compact height variant for dense composer rows. */
  compact?: boolean;
  className?: string;
  dataTestId?: string;
}

interface AttachmentCopy {
  removeAria: (name: string) => string;
  okTooltip: (exactTokens: string, pct: string | null) => string;
  warnTooltip: (exactTokens: string, pct: string | null) => string;
  heavyTooltip: (exactTokens: string, pct: string | null) => string;
}

const EN_COPY: AttachmentCopy = {
  removeAria: (name) => `Remove attachment ${name}`,
  okTooltip: (exact, pct) =>
    pct
      ? `Estimated ${exact} tokens (${pct} of context budget)`
      : `Estimated ${exact} tokens`,
  warnTooltip: (exact, pct) =>
    pct
      ? `Moderate context weight: ~${exact} tokens (${pct} of budget). Consider trimming unused sections.`
      : `Moderate context weight: ~${exact} tokens. Consider trimming unused sections.`,
  heavyTooltip: (exact, pct) =>
    pct
      ? `Heavy attachment exceeds context budget threshold: ~${exact} tokens (${pct} of budget). Summarize or split to avoid truncation.`
      : `Heavy attachment exceeds budget threshold: ~${exact} tokens. Summarize or split to avoid truncation.`,
};

const ZH_COPY: AttachmentCopy = {
  removeAria: (name) => `移除附件 ${name}`,
  okTooltip: (exact, pct) =>
    pct
      ? `预计占用约 ${exact} tokens（占上下文预算 ${pct}）`
      : `预计占用约 ${exact} tokens`,
  warnTooltip: (exact, pct) =>
    pct
      ? `上下文占比偏高：约 ${exact} tokens（占预算 ${pct}），建议裁剪无关片段。`
      : `上下文占比偏高：约 ${exact} tokens，建议裁剪无关片段。`,
  heavyTooltip: (exact, pct) =>
    pct
      ? `附件体积超出预算阈值：约 ${exact} tokens（占预算 ${pct}），建议摘要或拆分以防截断。`
      : `附件体积超出预算阈值：约 ${exact} tokens，建议摘要或拆分以防截断。`,
};

function inferMimeHintFromName(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'sql':
      return 'application/sql';
    case 'json':
      return 'application/json';
    case 'csv':
      return 'text/csv';
    case 'tsv':
      return 'text/tab-separated-values';
    case 'ts':
    case 'tsx':
      return 'text/typescript';
    case 'js':
    case 'jsx':
    case 'mjs':
      return 'text/javascript';
    case 'py':
      return 'text/x-python';
    case 'md':
    case 'markdown':
      return 'text/markdown';
    case 'pdf':
      return 'application/pdf';
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'webp':
    case 'gif':
      return `image/${ext === 'jpg' ? 'jpeg' : ext}`;
    default:
      return '';
  }
}

function renderFileIcon(name: string, mime: string) {
  const lowerMime = mime.toLowerCase();
  const ext = name.split('.').pop()?.toLowerCase() ?? '';

  if (lowerMime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) {
    return <FileImageOutlined aria-hidden="true" />;
  }
  if (lowerMime.includes('pdf') || ext === 'pdf') {
    return <FilePdfOutlined aria-hidden="true" />;
  }
  if (lowerMime.includes('csv') || lowerMime.includes('excel') || lowerMime.includes('spreadsheet') || ['csv', 'tsv', 'xlsx', 'xls'].includes(ext)) {
    return <FileExcelOutlined aria-hidden="true" />;
  }
  if (lowerMime.includes('markdown') || ['md', 'markdown'].includes(ext)) {
    return <FileMarkdownOutlined aria-hidden="true" />;
  }
  if (
    isDenseCodeMime(lowerMime) ||
    ['sql', 'ts', 'tsx', 'js', 'jsx', 'py', 'go', 'rs', 'java', 'json', 'yaml', 'yml', 'sh', 'diff'].includes(ext)
  ) {
    return <CodeOutlined aria-hidden="true" />;
  }
  if (lowerMime.startsWith('text/') || ['txt', 'log'].includes(ext)) {
    return <FileTextOutlined aria-hidden="true" />;
  }
  return <FileOutlined aria-hidden="true" />;
}

export const AttachmentWeightChip = memo(function AttachmentWeightChip({
  name,
  bytesOrText = 0,
  mimeType,
  estimatedTokens,
  contextBudgetTokens = null,
  warnTokens,
  heavyTokens,
  warningText,
  onRemove,
  onClick,
  disabled = false,
  compact = false,
  className,
  dataTestId = 'attachment-weight-chip',
}: AttachmentWeightChipProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.language || 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const effectiveMime = mimeType?.trim() || inferMimeHintFromName(name);

  const tokens = useMemo(() => {
    if (typeof estimatedTokens === 'number' && Number.isFinite(estimatedTokens) && estimatedTokens >= 0) {
      return Math.round(estimatedTokens);
    }
    return estimateAttachmentTokens(bytesOrText, effectiveMime);
  }, [estimatedTokens, bytesOrText, effectiveMime]);

  const tier = useMemo(
    () =>
      resolveAttachmentWeightTier(tokens, {
        contextBudgetTokens,
        warnTokens,
        heavyTokens,
      }),
    [tokens, contextBudgetTokens, warnTokens, heavyTokens],
  );

  const weightLabel = formatCompactTokens(tokens);
  const exactTokens = groupDigits(tokens);
  const pctLabel =
    typeof contextBudgetTokens === 'number' &&
    Number.isFinite(contextBudgetTokens) &&
    contextBudgetTokens > 0
      ? `${Math.max(1, Math.round((tokens / contextBudgetTokens) * 100))}%`
      : null;

  const tooltipTitle =
    tier === 'heavy'
      ? warningText || copy.heavyTooltip(exactTokens, pctLabel)
      : tier === 'warn'
        ? warningText || copy.warnTooltip(exactTokens, pctLabel)
        : copy.okTooltip(exactTokens, pctLabel);

  const chipClasses = [
    'wb-sp-attach-chip',
    `wb-sp-attach-chip--tier-${tier}`,
    compact ? 'wb-sp-attach-chip--compact' : '',
    onClick ? 'wb-sp-attach-chip--clickable' : '',
    disabled ? 'wb-sp-attach-chip--disabled' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const contentBody = (
    <>
      <span className="wb-sp-attach-icon">{renderFileIcon(name, effectiveMime)}</span>
      <span className="wb-sp-attach-name" title={name}>
        {name}
      </span>
      <span className="wb-sp-attach-sep" aria-hidden="true">
        ·
      </span>
      <span className="wb-sp-attach-weight" data-testid={`${dataTestId}-weight`}>
        {tier === 'heavy' ? (
          <WarningOutlined aria-hidden="true" />
        ) : tier === 'warn' ? (
          <ExclamationCircleOutlined aria-hidden="true" />
        ) : null}
        <span>{weightLabel}</span>
      </span>
    </>
  );

  const chipNode = (
    <span
      className={chipClasses}
      data-testid={dataTestId}
      data-weight-tier={tier}
      data-estimated-tokens={tokens}
      data-warning-tooltip={tier !== 'ok' ? tooltipTitle : undefined}
    >
      {onClick ? (
        <button
          type="button"
          className="wb-sp-attach-chip-main"
          disabled={disabled}
          onClick={onClick}
        >
          {contentBody}
        </button>
      ) : (
        <span className="wb-sp-attach-chip-main">{contentBody}</span>
      )}

      {onRemove ? (
        <button
          type="button"
          className="wb-sp-attach-remove"
          aria-label={copy.removeAria(name)}
          title={copy.removeAria(name)}
          data-testid={`${dataTestId}-remove`}
          disabled={disabled}
          onClick={onRemove}
        >
          <CloseOutlined aria-hidden="true" style={{ fontSize: 10 }} />
        </button>
      ) : null}
    </span>
  );

  return (
    <Tooltip title={tooltipTitle} placement="top">
      {chipNode}
    </Tooltip>
  );
});

AttachmentWeightChip.displayName = 'AttachmentWeightChip';

export default AttachmentWeightChip;
