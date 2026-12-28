/**
 * Wave 56 FE-10 — CommandQuickSwitcherBar (R7/R8/R14).
 *
 * Compact live entity-reference chip strip for the AI Workbench composer:
 * - Renders active `@file`, `@sop`, `@employee`, `@kb`, `/slash` (and compatible
 *   mention kinds) chips with semantic kind icon and tabular token weight estimate;
 * - Click-to-preview popover snippet with Escape / outside-click dismissal;
 * - 1-click remove button (`onRemove(id)`);
 * - Quick insert trigger pills (`+ @SOP`, `+ @KB`, `+ /Snippet`) invoking
 *   `onInsertTrigger(prefix)` for instant composer trigger insertion.
 */
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  BookOutlined,
  BranchesOutlined,
  CloseOutlined,
  CodeOutlined,
  FileTextOutlined,
  PlayCircleOutlined,
  RobotOutlined,
  ScheduleOutlined,
  SlidersOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import './workbench-power-wave56.css';

export type QuickRefKind =
  | 'file'
  | 'sop'
  | 'employee'
  | 'kb'
  | 'slash'
  | 'task'
  | 'execution'
  | 'preset';

export type QuickRefWeightTier = 'ok' | 'warn' | 'heavy';

export interface QuickSwitcherReferenceItem {
  /** Unique identifier passed to `onRemove(id)`. */
  id: string;
  /** Entity / command reference kind (`file`, `sop`, `employee`, `kb`, `slash`, etc.). */
  kind: QuickRefKind;
  /** Human-readable name (e.g. `schema.sql`, `incident-triage`, `SRE On-Call`, `/summarize`). */
  label: string;
  /** Optional explicit prefix override (defaults to `'/'` for `slash`, `'@'` otherwise). */
  prefix?: '@' | '/';
  /** Optional secondary metadata shown in preview popover (path, department, version). */
  subtitle?: string | null;
  /** Optional preview snippet content revealed when clicking the chip. */
  snippet?: string | null;
  /** Optional pre-computed token estimate; overrides heuristic estimation when > 0. */
  estimatedTokens?: number | null;
  /** Optional byte count used for heuristic token estimation when `snippet` is absent. */
  bytes?: number | null;
  /** Optional status/category badge shown inside the preview popover header. */
  badge?: string | null;
}

export interface QuickInsertPillOption {
  id: string;
  /** Trigger prefix emitted via `onInsertTrigger(prefix)`, e.g. `'@sop:'`, `'@kb:'`, `'/'`. */
  prefix: string;
  kind: QuickRefKind;
  label: string | { readonly zh: string; readonly en: string };
  description?: string | { readonly zh: string; readonly en: string };
}

export interface CommandQuickSwitcherBarProps {
  /** Active entity & slash command references attached to the composer draft. */
  references: readonly QuickSwitcherReferenceItem[];
  /** Called when the user removes a chip by its `id`. */
  onRemove?: (id: string) => void;
  /** Called when the user clicks a quick-insert pill (`+ @SOP`, `+ @KB`, `+ /Snippet`). */
  onInsertTrigger?: (prefix: string) => void;
  /** Optional callback to clear all active references at once. */
  onClearAll?: () => void;
  /** Override default quick-insert pills (defaults to `+ @SOP`, `+ @KB`, `+ /Snippet`). */
  quickInsertPills?: readonly QuickInsertPillOption[];
  /** Hide quick-insert pills if only rendering active references. Defaults to `true`. */
  showQuickInsertPills?: boolean;
  /** Popover placement relative to the chip strip. Defaults to `'above'`. */
  popoverPlacement?: 'above' | 'below';
  /** Compact vertical padding variant. */
  compact?: boolean;
  /** Disable remove, clear, and insert actions (e.g. while sending). */
  disabled?: boolean;
  /** Optional explicit token warning/heavy thresholds. */
  warnTokens?: number;
  heavyTokens?: number;
  /** Optional explicit locale override (`'zh' | 'en'`). */
  locale?: 'zh' | 'en';
  className?: string;
  style?: CSSProperties;
}

export const DEFAULT_QUICK_REF_WARN_TOKENS = 4_000;
export const DEFAULT_QUICK_REF_HEAVY_TOKENS = 12_000;

// eslint-disable-next-line react-refresh/only-export-components
export const DEFAULT_QUICK_INSERT_PILLS: readonly QuickInsertPillOption[] = [
  {
    id: 'sop',
    prefix: '@sop:',
    kind: 'sop',
    label: { zh: '+ @SOP', en: '+ @SOP' },
    description: { zh: '快速引用标准作业流程', en: 'Insert SOP reference trigger' },
  },
  {
    id: 'kb',
    prefix: '@kb:',
    kind: 'kb',
    label: { zh: '+ @KB', en: '+ @KB' },
    description: { zh: '快速引用知识库文档', en: 'Insert knowledge base trigger' },
  },
  {
    id: 'snippet',
    prefix: '/',
    kind: 'slash',
    label: { zh: '+ /片段', en: '+ /Snippet' },
    description: { zh: '快速唤起斜杠命令与提示词片段', en: 'Insert slash command or prompt snippet' },
  },
] as const;

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/g;

interface QuickBarCopy {
  regionAria: string;
  insertGroupAria: string;
  previewAria: (name: string) => string;
  removeAria: (name: string) => string;
  removeBtn: string;
  clearAll: string;
  noSnippet: string;
  estContext: (formatted: string) => string;
  totalSummary: (count: number, formatted: string) => string;
  kinds: Record<QuickRefKind, string>;
}

const EN_COPY: QuickBarCopy = {
  regionAria: 'Active context references and quick triggers',
  insertGroupAria: 'Quick insert triggers',
  previewAria: (name) => `Preview snippet for ${name}`,
  removeAria: (name) => `Remove reference ${name}`,
  removeBtn: 'Remove',
  clearAll: 'Clear',
  noSnippet: 'No preview snippet attached for this reference yet.',
  estContext: (formatted) => `Estimated context: ${formatted}`,
  totalSummary: (count, formatted) =>
    `${count} ${count === 1 ? 'ref' : 'refs'} · ${formatted}`,
  kinds: {
    file: 'File',
    sop: 'SOP',
    employee: 'Employee',
    kb: 'Knowledge Base',
    slash: 'Slash Command',
    task: 'Task',
    execution: 'Execution',
    preset: 'Preset',
  },
};

const ZH_COPY: QuickBarCopy = {
  regionAria: '当前上下文引用与快捷触发器',
  insertGroupAria: '快捷插入触发词',
  previewAria: (name) => `预览引用片段：${name}`,
  removeAria: (name) => `移除引用 ${name}`,
  removeBtn: '移除',
  clearAll: '清空',
  noSnippet: '该引用暂无可预览的上下文摘要。',
  estContext: (formatted) => `预计上下文占用：${formatted}`,
  totalSummary: (count, formatted) => `${count} 项引用 · ${formatted}`,
  kinds: {
    file: '文件',
    sop: 'SOP',
    employee: '数字员工',
    kb: '知识库',
    slash: '斜杠命令',
    task: '任务',
    execution: '执行记录',
    preset: '预设',
  },
};

/**
 * Pure heuristic token estimator for an entity/command reference chip.
 * Prioritizes explicit `estimatedTokens`, then snippet text (CJK-weighted),
 * then `bytes`, and finally falls back to a lightweight label baseline.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function estimateQuickRefTokens(
  item: Pick<QuickSwitcherReferenceItem, 'estimatedTokens' | 'snippet' | 'bytes' | 'label'>,
): number {
  if (
    typeof item.estimatedTokens === 'number' &&
    Number.isFinite(item.estimatedTokens) &&
    item.estimatedTokens > 0
  ) {
    return Math.round(item.estimatedTokens);
  }

  if (typeof item.snippet === 'string' && item.snippet.trim().length > 0) {
    const text = item.snippet.trim();
    const cjkCount = text.match(CJK_RE)?.length ?? 0;
    const otherCount = Math.max(0, text.length - cjkCount);
    return Math.max(1, Math.round(cjkCount / 1.2 + otherCount / 3.6));
  }

  if (typeof item.bytes === 'number' && Number.isFinite(item.bytes) && item.bytes > 0) {
    return Math.max(1, Math.round(item.bytes / 4));
  }

  const labelLen = (item.label ?? '').trim().length;
  if (labelLen === 0) return 0;
  return Math.max(4, Math.round(labelLen / 2.5));
}

/** Format a token estimate into compact tabular copy (e.g. `~420 tok`, `~2.4k tok`). */
// eslint-disable-next-line react-refresh/only-export-components
export function formatQuickRefTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0 tok';
  const rounded = Math.round(tokens);
  if (rounded < 1_000) return `~${rounded} tok`;
  if (rounded < 100_000) {
    return `~${(rounded / 1_000).toFixed(1).replace(/\.0$/, '')}k tok`;
  }
  if (rounded < 1_000_000) {
    return `~${Math.round(rounded / 1_000)}k tok`;
  }
  return `~${(rounded / 1_000_000).toFixed(1).replace(/\.0$/, '')}M tok`;
}

/** Classify token weight against warning/heavy thresholds. */
// eslint-disable-next-line react-refresh/only-export-components
export function resolveQuickRefWeightTier(
  tokens: number,
  warnTokens = DEFAULT_QUICK_REF_WARN_TOKENS,
  heavyTokens = DEFAULT_QUICK_REF_HEAVY_TOKENS,
): QuickRefWeightTier {
  if (!Number.isFinite(tokens) || tokens <= 0) return 'ok';
  if (tokens >= heavyTokens) return 'heavy';
  if (tokens >= warnTokens) return 'warn';
  return 'ok';
}

/** Sum estimated tokens across all active references. */
// eslint-disable-next-line react-refresh/only-export-components
export function sumQuickRefTokens(
  items: readonly QuickSwitcherReferenceItem[],
): number {
  let total = 0;
  for (const item of items) {
    total += estimateQuickRefTokens(item);
  }
  return total;
}

function formatDisplayLabel(item: QuickSwitcherReferenceItem): string {
  const trimmed = item.label.trim();
  const prefix = item.prefix ?? (item.kind === 'slash' ? '/' : '@');
  if (!trimmed) return prefix;
  if (trimmed.startsWith('@') || trimmed.startsWith('/')) {
    return trimmed;
  }
  return `${prefix}${trimmed}`;
}

function getKindCssModifier(kind: QuickRefKind): string {
  switch (kind) {
    case 'file':
    case 'task':
      return 'file';
    case 'sop':
    case 'execution':
      return 'sop';
    case 'employee':
      return 'employee';
    case 'kb':
      return 'kb';
    case 'slash':
    case 'preset':
      return 'slash';
  }
}

function getKindIcon(kind: QuickRefKind): ReactNode {
  switch (kind) {
    case 'file':
      return <FileTextOutlined aria-hidden />;
    case 'sop':
      return <BranchesOutlined aria-hidden />;
    case 'employee':
      return <RobotOutlined aria-hidden />;
    case 'kb':
      return <BookOutlined aria-hidden />;
    case 'slash':
      return <CodeOutlined aria-hidden />;
    case 'task':
      return <ScheduleOutlined aria-hidden />;
    case 'execution':
      return <PlayCircleOutlined aria-hidden />;
    case 'preset':
      return <SlidersOutlined aria-hidden />;
  }
}

function resolveLocalizedText(
  value: string | { readonly zh: string; readonly en: string } | undefined,
  isZh: boolean,
): string | undefined {
  if (!value) return undefined;
  if (typeof value === 'string') return value;
  return isZh ? value.zh : value.en;
}

function CommandQuickSwitcherBarImpl({
  references,
  onRemove,
  onInsertTrigger,
  onClearAll,
  quickInsertPills = DEFAULT_QUICK_INSERT_PILLS,
  showQuickInsertPills = true,
  popoverPlacement = 'above',
  compact = false,
  disabled = false,
  warnTokens = DEFAULT_QUICK_REF_WARN_TOKENS,
  heavyTokens = DEFAULT_QUICK_REF_HEAVY_TOKENS,
  locale,
  className,
  style,
}: CommandQuickSwitcherBarProps) {
  const { i18n } = useTranslation();
  const isZh = useMemo(() => {
    if (locale) return locale === 'zh';
    const lang = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase();
    return lang.startsWith('zh');
  }, [locale, i18n.resolvedLanguage, i18n.language]);
  const copy = isZh ? ZH_COPY : EN_COPY;

  const [openPreviewId, setOpenPreviewId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const popoverIdPrefix = useId();

  // Close popover if the referenced item was removed externally.
  useEffect(() => {
    if (openPreviewId && !references.some((item) => item.id === openPreviewId)) {
      setOpenPreviewId(null);
    }
  }, [openPreviewId, references]);

  // Dismiss popover on Escape or outside pointer click.
  useEffect(() => {
    if (!openPreviewId || typeof document === 'undefined') return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpenPreviewId(null);
      }
    };

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (rootRef.current && target && !rootRef.current.contains(target)) {
        setOpenPreviewId(null);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [openPreviewId]);

  const handleTogglePreview = useCallback((id: string) => {
    setOpenPreviewId((prev) => (prev === id ? null : id));
  }, []);

  const handleRemoveItem = useCallback(
    (id: string) => {
      if (disabled) return;
      setOpenPreviewId((prev) => (prev === id ? null : prev));
      onRemove?.(id);
    },
    [disabled, onRemove],
  );

  const totalTokens = useMemo(() => sumQuickRefTokens(references), [references]);
  const hasReferences = references.length > 0;
  const hasInserts = showQuickInsertPills && quickInsertPills.length > 0;

  if (!hasReferences && !hasInserts) {
    return null;
  }

  return (
    <div
      ref={rootRef}
      role="region"
      aria-label={copy.regionAria}
      data-testid="command-quick-switcher-bar"
      className={[
        'acf-w56-qbar',
        compact ? 'acf-w56-qbar--compact' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={style}
    >
      {hasReferences ? (
        <div className="acf-w56-qbar-chips" data-testid="quick-switcher-active-chips">
          {references.map((item) => {
            const displayLabel = formatDisplayLabel(item);
            const tokens = estimateQuickRefTokens(item);
            const formattedTokens = formatQuickRefTokens(tokens);
            const tier = resolveQuickRefWeightTier(tokens, warnTokens, heavyTokens);
            const isOpen = openPreviewId === item.id;
            const popoverId = `${popoverIdPrefix}-${item.id}`;
            const kindMod = getKindCssModifier(item.kind);
            const kindLabel = copy.kinds[item.kind];

            return (
              <div
                key={item.id}
                className="acf-w56-qbar-chip-anchor"
                data-testid={`quick-ref-chip-${item.id}`}
                data-ref-kind={item.kind}
              >
                <div
                  className={`acf-w56-qbar-chip acf-w56-qbar-chip--${kindMod}`}
                  data-open={isOpen ? 'true' : undefined}
                >
                  <button
                    type="button"
                    className="acf-w56-qbar-chip-trigger"
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? popoverId : undefined}
                    aria-label={copy.previewAria(displayLabel)}
                    data-testid={`quick-ref-preview-btn-${item.id}`}
                    onClick={() => handleTogglePreview(item.id)}
                  >
                    <span className="acf-w56-qbar-chip-icon">
                      {getKindIcon(item.kind)}
                    </span>
                    <span className="acf-w56-qbar-chip-label" title={displayLabel}>
                      {displayLabel}
                    </span>
                    <span
                      className="acf-w56-qbar-chip-weight"
                      data-tier={tier}
                      data-testid={`quick-ref-tokens-${item.id}`}
                    >
                      {formattedTokens}
                    </span>
                  </button>

                  {onRemove ? (
                    <button
                      type="button"
                      className="acf-w56-qbar-chip-remove"
                      disabled={disabled}
                      aria-label={copy.removeAria(displayLabel)}
                      data-testid={`quick-ref-remove-${item.id}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        handleRemoveItem(item.id);
                      }}
                    >
                      <CloseOutlined aria-hidden />
                    </button>
                  ) : null}
                </div>

                {isOpen ? (
                  <div
                    id={popoverId}
                    role="dialog"
                    aria-label={copy.previewAria(displayLabel)}
                    data-testid={`quick-ref-popover-${item.id}`}
                    className={[
                      'acf-w56-qbar-popover',
                      popoverPlacement === 'below' ? 'acf-w56-qbar-popover--below' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <div className="acf-w56-qbar-popover-head">
                      <div className="acf-w56-qbar-popover-title-wrap">
                        <span className="acf-w56-qbar-popover-title">
                          {displayLabel}
                        </span>
                        {item.subtitle ? (
                          <span className="acf-w56-qbar-popover-sub">
                            {item.subtitle}
                          </span>
                        ) : null}
                      </div>
                      <div className="acf-w56-qbar-popover-meta">
                        <span className="acf-w56-qbar-popover-badge">{kindLabel}</span>
                        {item.badge ? (
                          <span className="acf-w56-qbar-popover-badge">
                            {item.badge}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {item.snippet && item.snippet.trim().length > 0 ? (
                      <pre
                        className="acf-w56-qbar-popover-snippet"
                        data-testid={`quick-ref-snippet-${item.id}`}
                      >
                        {item.snippet}
                      </pre>
                    ) : (
                      <div className="acf-w56-qbar-popover-empty">
                        {copy.noSnippet}
                      </div>
                    )}

                    <div className="acf-w56-qbar-popover-foot">
                      <span>{copy.estContext(formattedTokens)}</span>
                      {onRemove ? (
                        <button
                          type="button"
                          className="acf-w56-qbar-popover-foot-btn"
                          disabled={disabled}
                          data-testid={`quick-ref-popover-remove-${item.id}`}
                          onClick={() => handleRemoveItem(item.id)}
                        >
                          <CloseOutlined aria-hidden />
                          <span>{copy.removeBtn}</span>
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {hasReferences && hasInserts ? (
        <span className="acf-w56-qbar-divider" aria-hidden="true" />
      ) : null}

      {hasInserts ? (
        <div
          className="acf-w56-qbar-inserts"
          role="group"
          aria-label={copy.insertGroupAria}
          data-testid="quick-switcher-insert-pills"
        >
          {quickInsertPills.map((pill) => {
            const pillLabel = resolveLocalizedText(pill.label, isZh) ?? pill.prefix;
            const pillDesc = resolveLocalizedText(pill.description, isZh);
            return (
              <button
                key={pill.id}
                type="button"
                className="acf-w56-qbar-insert-pill"
                disabled={disabled}
                title={pillDesc}
                aria-label={pillDesc ?? pillLabel}
                data-testid={`quick-insert-pill-${pill.id}`}
                onClick={() => onInsertTrigger?.(pill.prefix)}
              >
                {pillLabel}
              </button>
            );
          })}
        </div>
      ) : null}

      {hasReferences ? (
        <div className="acf-w56-qbar-summary" data-testid="quick-switcher-summary">
          <span>{copy.totalSummary(references.length, formatQuickRefTokens(totalTokens))}</span>
          {onClearAll && references.length > 1 ? (
            <button
              type="button"
              className="acf-w56-qbar-clear-btn"
              disabled={disabled}
              data-testid="quick-switcher-clear-all"
              onClick={onClearAll}
            >
              {copy.clearAll}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export const CommandQuickSwitcherBar = memo(CommandQuickSwitcherBarImpl);
CommandQuickSwitcherBar.displayName = 'CommandQuickSwitcherBar';

export default CommandQuickSwitcherBar;
