/**
 * Wave 57 FE-7 — TurnToolGroupCard & 5x5 SVG Dot-Matrix Indicator (from `R8` + `R10`).
 *
 * Per-turn inline consecutive tool-call grouping ribbon:
 * - Pure `groupConsecutiveToolCalls(calls)` clustering consecutive invocations
 *   into semantic verbs (`Search`, `Read`, `Run`, `MCP`, `Other`).
 * - Single-line collapsible summary (e.g.
 *   `"Searched 3 KB docs, ran 2 commands · 2.4s · 1 failed"`) paired with a
 *   14px opacity-only 5x5 SVG dot-matrix phase indicator
 *   (`thinking | running | waiting | degraded`, static under
 *   `prefers-reduced-motion: reduce`).
 * - Expands smoothly (GPU-only `opacity` + `transform`) into individual tool rows.
 */
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type CSSProperties,
} from 'react';
import { RightOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { WorkbenchToolCall } from '../../pages/workbench/types-public';
import './workbench-streaming-wave57.css';
import {
  buildToolGroupPreview,
  isToolPreviewTruncated,
  TOOL_PREVIEW_INDENT_PX,
  TOOL_PREVIEW_MAX_HEIGHT_PX,
} from './timeline/toolGroupPreview';
import './timeline/tool-group-preview.css';

export type ToolSemanticVerb = 'Search' | 'Read' | 'Run' | 'MCP' | 'Other';

export type DotMatrixPhase = 'thinking' | 'running' | 'waiting' | 'degraded';

export interface TurnToolCallItem extends WorkbenchToolCall {
  /** Optional explicit duration in milliseconds; falls back to createdAt -> stateChangedAt. */
  durationMs?: number | null;
}

export interface ConsecutiveToolCallGroup {
  readonly id: string;
  readonly verb: ToolSemanticVerb;
  readonly calls: readonly TurnToolCallItem[];
  readonly count: number;
  readonly failedCount: number;
  readonly runningCount: number;
  readonly waitingCount: number;
  readonly totalDurationMs: number | null;
}

export interface DotMatrixPhaseIndicatorProps {
  phase: DotMatrixPhase;
  /** Render static pattern without opacity animation (auto-true under prefers-reduced-motion). */
  isStatic?: boolean;
  className?: string;
  testId?: string;
}

export interface TurnToolGroupCardProps {
  /** Tool calls executed within a single assistant turn. */
  calls: readonly TurnToolCallItem[];
  /** Explicit activity phase override; auto-derived from `calls` when omitted. */
  phase?: DotMatrixPhase;
  /** Whether the turn is actively streaming/executing (controls dot-matrix motion). */
  active?: boolean;
  /** Initial expanded state (defaults to `false`). */
  defaultExpanded?: boolean;
  /** Controlled expanded state. */
  expanded?: boolean;
  /** Called whenever expanded state changes. */
  onExpandedChange?: (expanded: boolean) => void;
  /** Called when an individual tool row is clicked. */
  onSelectToolCall?: (call: TurnToolCallItem) => void;
  /** Optional explicit locale override (`'zh' | 'en'`). */
  locale?: 'zh' | 'en';
  className?: string;
  style?: CSSProperties;
}

const FAILED_STATUSES = new Set([
  'error',
  'failed',
  'denied',
  'timeout',
  'circuit_open',
]);

const RUNNING_STATUSES = new Set(['running', 'pending', 'in_flight']);

const WAITING_STATUSES = new Set([
  'awaiting_approval',
  'waiting_approval',
  'waiting_input',
]);

const OK_STATUSES = new Set(['ok', 'success', 'succeeded', 'completed']);

const MCP_RE = /^(?:mcp[_:.-]|ext_mcp_|server:|tool_mcp_)|[.:_-]mcp[.:_-]/i;
const SEARCH_RE =
  /(?:^|[_.:/-])(search|find|grep|ripgrep|glob|lookup|query|kb|knowledge|rag|vector|semantic|web_search|doc_search)(?:$|[_.:/-])/i;
const KB_DOC_RE = /(?:kb|knowledge|doc|docs|wiki|rag|manual|runbook|sop)/i;
const READ_RE =
  /(?:^|[_.:/-])(read|get|fetch|list|ls|cat|view|inspect|describe|open|stat|head|tail|show|diff|load)(?:$|[_.:/-])/i;
const RUN_RE =
  /(?:^|[_.:/-])(run|exec|execute|shell|bash|sh|terminal|cmd|command|sql|script|eval|test|build|deploy|curl|http|python|node|write|edit|patch|apply)(?:$|[_.:/-])/i;

interface ToolGroupCopy {
  readonly clauseSep: string;
  readonly dotSep: string;
  readonly failedSuffix: (n: number) => string;
  readonly waitingSuffix: (n: number) => string;
  readonly runningSuffix: (n: number) => string;
  readonly callCount: (n: number) => string;
  readonly regionLabel: string;
  readonly expandHint: string;
  readonly collapseHint: string;
  readonly verbLabels: Record<ToolSemanticVerb, string>;
  readonly statusLabels: {
    readonly ok: string;
    readonly running: string;
    readonly waiting: string;
    readonly failed: string;
    readonly other: string;
  };
}

const EN_COPY: ToolGroupCopy = {
  clauseSep: ', ',
  dotSep: ' · ',
  failedSuffix: (n) => `${n} failed`,
  waitingSuffix: (n) => `${n} awaiting approval`,
  runningSuffix: (n) => `${n} running`,
  callCount: (n) => `${n}`,
  regionLabel: 'Turn tool activity summary',
  expandHint: 'Expand tool call details',
  collapseHint: 'Collapse tool call details',
  verbLabels: {
    Search: 'Search',
    Read: 'Read',
    Run: 'Run',
    MCP: 'MCP',
    Other: 'Other',
  },
  statusLabels: {
    ok: 'Done',
    running: 'Running',
    waiting: 'Approval',
    failed: 'Failed',
    other: 'Done',
  },
};

const ZH_COPY: ToolGroupCopy = {
  clauseSep: '，',
  dotSep: ' · ',
  failedSuffix: (n) => `${n} 项失败`,
  waitingSuffix: (n) => `${n} 项待审批`,
  runningSuffix: (n) => `${n} 项执行中`,
  callCount: (n) => `${n}`,
  regionLabel: '本轮工具调用摘要',
  expandHint: '展开工具调用明细',
  collapseHint: '收起工具调用明细',
  verbLabels: {
    Search: '检索',
    Read: '读取',
    Run: '执行',
    MCP: 'MCP',
    Other: '其他',
  },
  statusLabels: {
    ok: '完成',
    running: '执行中',
    waiting: '待审批',
    failed: '失败',
    other: '完成',
  },
};

// eslint-disable-next-line react-refresh/only-export-components
export function classifyToolSemanticVerb(toolName: string): ToolSemanticVerb {
  const normalized = toolName.trim();
  if (!normalized) return 'Other';
  if (MCP_RE.test(normalized)) return 'MCP';
  if (SEARCH_RE.test(normalized)) return 'Search';
  if (READ_RE.test(normalized)) return 'Read';
  if (RUN_RE.test(normalized)) return 'Run';
  return 'Other';
}

function resolveCallDurationMs(call: TurnToolCallItem): number | null {
  if (typeof call.durationMs === 'number' && Number.isFinite(call.durationMs) && call.durationMs >= 0) {
    return call.durationMs;
  }
  if (!call.createdAt || !call.stateChangedAt) return null;
  const start = new Date(call.createdAt).getTime();
  const end = new Date(call.stateChangedAt).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return end - start;
}

function classifyStatusKind(status: string): 'ok' | 'running' | 'waiting' | 'failed' | 'other' {
  const lower = status.toLowerCase();
  if (FAILED_STATUSES.has(lower)) return 'failed';
  if (WAITING_STATUSES.has(lower)) return 'waiting';
  if (RUNNING_STATUSES.has(lower)) return 'running';
  if (OK_STATUSES.has(lower)) return 'ok';
  return 'other';
}

/**
 * Pure helper grouping consecutive tool calls sharing the same semantic verb
 * (`Search`, `Read`, `Run`, `MCP`, `Other`) while preserving execution order.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function groupConsecutiveToolCalls(
  calls: readonly TurnToolCallItem[],
): ConsecutiveToolCallGroup[] {
  if (calls.length === 0) return [];

  const groups: ConsecutiveToolCallGroup[] = [];
  let currentVerb: ToolSemanticVerb | null = null;
  let bucket: TurnToolCallItem[] = [];

  const flush = () => {
    if (bucket.length === 0 || currentVerb === null) return;
    let failedCount = 0;
    let runningCount = 0;
    let waitingCount = 0;
    let durationSum = 0;
    let durationSeen = 0;

    for (const call of bucket) {
      const kind = classifyStatusKind(call.status);
      if (kind === 'failed') failedCount += 1;
      else if (kind === 'running') runningCount += 1;
      else if (kind === 'waiting') waitingCount += 1;

      const ms = resolveCallDurationMs(call);
      if (ms !== null) {
        durationSum += ms;
        durationSeen += 1;
      }
    }

    groups.push({
      id: `${currentVerb.toLowerCase()}-${groups.length}`,
      verb: currentVerb,
      calls: bucket,
      count: bucket.length,
      failedCount,
      runningCount,
      waitingCount,
      totalDurationMs: durationSeen > 0 ? durationSum : null,
    });
    bucket = [];
  };

  for (const call of calls) {
    const verb = classifyToolSemanticVerb(call.toolName);
    if (currentVerb !== null && verb !== currentVerb) {
      flush();
    }
    currentVerb = verb;
    bucket.push(call);
  }
  flush();

  return groups;
}

/** Formats duration concisely in tabular units (e.g. `420ms`, `2.4s`, `1m 12s`). */
// eslint-disable-next-line react-refresh/only-export-components
export function formatToolDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(1)}s`;
  }
  const mins = Math.floor(seconds / 60);
  const remSec = Math.round(seconds % 60);
  return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
}

/** Derives the default 5x5 dot-matrix phase from a turn's tool calls. */
// eslint-disable-next-line react-refresh/only-export-components
export function deriveDotMatrixPhase(calls: readonly TurnToolCallItem[]): DotMatrixPhase {
  let hasFailed = false;
  let hasWaiting = false;
  let hasRunning = false;

  for (const call of calls) {
    const kind = classifyStatusKind(call.status);
    if (kind === 'failed') hasFailed = true;
    else if (kind === 'waiting') hasWaiting = true;
    else if (kind === 'running') hasRunning = true;
  }

  if (hasFailed) return 'degraded';
  if (hasWaiting) return 'waiting';
  if (hasRunning) return 'running';
  return 'thinking';
}

function formatVerbClause(
  verb: ToolSemanticVerb,
  calls: readonly TurnToolCallItem[],
  locale: 'zh' | 'en',
  isFirst: boolean,
): string {
  const n = calls.length;
  if (locale === 'zh') {
    switch (verb) {
      case 'Search': {
        const isKb = calls.some((c) => KB_DOC_RE.test(c.toolName));
        return isKb ? `检索 ${n} 篇知识库文档` : `搜索 ${n} 项来源`;
      }
      case 'Read':
        return `读取 ${n} 个文件`;
      case 'Run':
        return `执行 ${n} 条命令`;
      case 'MCP':
        return `调用 ${n} 个 MCP 工具`;
      case 'Other':
        return `调用 ${n} 个工具`;
    }
  }

  let raw: string;
  switch (verb) {
    case 'Search': {
      const isKb = calls.some((c) => KB_DOC_RE.test(c.toolName));
      raw = isKb
        ? `searched ${n} KB ${n === 1 ? 'doc' : 'docs'}`
        : `searched ${n} ${n === 1 ? 'source' : 'sources'}`;
      break;
    }
    case 'Read':
      raw = `read ${n} ${n === 1 ? 'file' : 'files'}`;
      break;
    case 'Run':
      raw = `ran ${n} ${n === 1 ? 'command' : 'commands'}`;
      break;
    case 'MCP':
      raw = `called ${n} MCP ${n === 1 ? 'tool' : 'tools'}`;
      break;
    case 'Other':
      raw = `ran ${n} ${n === 1 ? 'tool' : 'tools'}`;
      break;
  }

  return isFirst ? raw[0].toUpperCase() + raw.slice(1) : raw;
}

/**
 * Formats a compact single-line summary from grouped tool calls, e.g.:
 * `"Searched 3 KB docs, ran 2 commands · 2.4s · 1 failed"`.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function formatToolGroupSummary(
  groups: readonly ConsecutiveToolCallGroup[],
  locale: 'zh' | 'en' = 'en',
): string {
  if (groups.length === 0) return '';

  const copy = locale === 'zh' ? ZH_COPY : EN_COPY;

  // Aggregate by verb in first-seen order so interleaved calls remain single-line and readable.
  const verbOrder: ToolSemanticVerb[] = [];
  const verbCalls = new Map<ToolSemanticVerb, TurnToolCallItem[]>();
  let totalDuration = 0;
  let durationSeen = false;
  let failedTotal = 0;
  let waitingTotal = 0;
  let runningTotal = 0;

  for (const group of groups) {
    let list = verbCalls.get(group.verb);
    if (!list) {
      list = [];
      verbCalls.set(group.verb, list);
      verbOrder.push(group.verb);
    }
    for (const call of group.calls) {
      list.push(call);
    }
    if (group.totalDurationMs !== null) {
      totalDuration += group.totalDurationMs;
      durationSeen = true;
    }
    failedTotal += group.failedCount;
    waitingTotal += group.waitingCount;
    runningTotal += group.runningCount;
  }

  const clauses = verbOrder.map((verb, idx) =>
    formatVerbClause(verb, verbCalls.get(verb) ?? [], locale, idx === 0),
  );

  const segments: string[] = [clauses.join(copy.clauseSep)];
  if (durationSeen) {
    segments.push(formatToolDuration(totalDuration));
  }
  if (failedTotal > 0) {
    segments.push(copy.failedSuffix(failedTotal));
  } else if (waitingTotal > 0) {
    segments.push(copy.waitingSuffix(waitingTotal));
  } else if (runningTotal > 0) {
    segments.push(copy.runningSuffix(runningTotal));
  }

  return segments.join(copy.dotSep);
}

interface DotCellSpec {
  readonly key: string;
  readonly row: number;
  readonly col: number;
  readonly x: number;
  readonly y: number;
}

const DOT_MATRIX_CELLS: readonly DotCellSpec[] = (() => {
  const cells: DotCellSpec[] = [];
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 5; col++) {
      cells.push({
        key: `${row}-${col}`,
        row,
        col,
        x: Number((0.5 + col * 2.75).toFixed(2)),
        y: Number((0.5 + row * 2.75).toFixed(2)),
      });
    }
  }
  return cells;
})();

function dotCellTiming(
  phase: DotMatrixPhase,
  row: number,
  col: number,
): { delayMs: number; staticOpacity: number } {
  const dr = Math.abs(row - 2);
  const dc = Math.abs(col - 2);

  switch (phase) {
    case 'thinking': {
      const manhattan = dr + dc;
      return {
        delayMs: (row + col) * 95,
        staticOpacity: manhattan <= 1 ? 0.92 : manhattan === 2 ? 0.56 : 0.28,
      };
    }
    case 'running': {
      const snakeIndex = row * 5 + (row % 2 === 0 ? col : 4 - col);
      const onChevron = col >= dr;
      return {
        delayMs: snakeIndex * 38,
        staticOpacity: onChevron ? 0.94 : 0.3,
      };
    }
    case 'waiting': {
      const ring = Math.max(dr, dc);
      const onHourglass = dc <= dr;
      return {
        delayMs: ring * 240,
        staticOpacity: onHourglass ? 0.88 : 0.26,
      };
    }
    case 'degraded': {
      const onCross = row === col || row + col === 4;
      return {
        delayMs: ((row + col) % 2) * 320,
        staticOpacity: onCross ? 0.96 : 0.24,
      };
    }
  }
}

function usePrefersReducedMotion(): boolean {
  const read = () =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const [reduced, setReduced] = useState<boolean>(read);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const handler = (event: MediaQueryListEvent) => setReduced(event.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', handler);
      return () => mq.removeEventListener('change', handler);
    }
    return undefined;
  }, []);

  return reduced;
}

/**
 * 14px opacity-only 5x5 SVG dot-matrix phase indicator.
 * Renders 25 crisp micro-cells; degrades to a static phase-distinct pattern
 * under `prefers-reduced-motion: reduce` or when `isStatic` is true.
 */
export const DotMatrixPhaseIndicator = memo(function DotMatrixPhaseIndicator({
  phase,
  isStatic = false,
  className,
  testId = 'dot-matrix-indicator',
}: DotMatrixPhaseIndicatorProps) {
  const reducedMotion = usePrefersReducedMotion();
  const effectiveStatic = isStatic || reducedMotion;

  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 14 14"
      aria-hidden="true"
      focusable="false"
      data-testid={testId}
      data-phase={phase}
      data-static={effectiveStatic ? 'true' : 'false'}
      className={[
        'acf-w57-dotmatrix',
        `acf-w57-dotmatrix--${phase}`,
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {DOT_MATRIX_CELLS.map((cell) => {
        const { delayMs, staticOpacity } = dotCellTiming(phase, cell.row, cell.col);
        const cellStyle = {
          '--dot-delay': `${delayMs}ms`,
          '--dot-static-opacity': String(staticOpacity),
        } as CSSProperties;

        return (
          <rect
            key={cell.key}
            x={cell.x}
            y={cell.y}
            width={2}
            height={2}
            rx={0.5}
            className="acf-w57-dotmatrix-cell"
            style={cellStyle}
          />
        );
      })}
    </svg>
  );
});

export const TurnToolGroupCard = memo(function TurnToolGroupCard({
  calls,
  phase,
  active,
  defaultExpanded = false,
  expanded: controlledExpanded,
  onExpandedChange,
  onSelectToolCall,
  locale,
  className,
  style,
}: TurnToolGroupCardProps) {
  const { i18n } = useTranslation();
  const resolvedLocale: 'zh' | 'en' =
    locale ?? (i18n.language?.toLowerCase().startsWith('zh') ? 'zh' : 'en');
  const copy = resolvedLocale === 'zh' ? ZH_COPY : EN_COPY;

  const panelId = useId();
  const [uncontrolledExpanded, setUncontrolledExpanded] = useState(defaultExpanded);
  const isExpanded = controlledExpanded ?? uncontrolledExpanded;

  const groups = useMemo(() => groupConsecutiveToolCalls(calls), [calls]);
  const derivedPhase = useMemo(() => phase ?? deriveDotMatrixPhase(calls), [phase, calls]);
  const summaryText = useMemo(
    () => formatToolGroupSummary(groups, resolvedLocale),
    [groups, resolvedLocale],
  );

  const hasLiveWork = useMemo(
    () =>
      calls.some((call) => {
        const kind = classifyStatusKind(call.status);
        return kind === 'running' || kind === 'waiting';
      }),
    [calls],
  );
  const isAnimated = active ?? (hasLiveWork || phase !== undefined);

  // R16：折叠态「正在运行什么」摘要预览；嵌套缩进计入高度估算，仅在真被截断时给出展开箭头。
  const previewRows = useMemo(
    () =>
      buildToolGroupPreview(groups, {
        verbLabels: copy.verbLabels,
        classify: classifyStatusKind,
      }),
    [groups, copy.verbLabels],
  );
  const previewTruncated = useMemo(
    () => isToolPreviewTruncated(previewRows, TOOL_PREVIEW_MAX_HEIGHT_PX),
    [previewRows],
  );

  const handleToggle = useCallback(() => {
    const next = !isExpanded;
    if (controlledExpanded === undefined) {
      setUncontrolledExpanded(next);
    }
    onExpandedChange?.(next);
  }, [controlledExpanded, isExpanded, onExpandedChange]);

  if (calls.length === 0) return null;

  const rootClassName = [
    'acf-w57-toolgroup',
    derivedPhase === 'degraded' ? 'acf-w57-toolgroup--degraded' : '',
    derivedPhase === 'waiting' ? 'acf-w57-toolgroup--waiting' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section
      className={rootClassName}
      style={style}
      aria-label={copy.regionLabel}
      data-testid="turn-tool-group-card"
      data-phase={derivedPhase}
      data-expanded={isExpanded ? 'true' : 'false'}
      data-truncated={previewTruncated ? 'true' : 'false'}
    >
      <button
        type="button"
        className="acf-w57-toolgroup-trigger"
        aria-expanded={isExpanded}
        aria-controls={panelId}
        title={isExpanded ? copy.collapseHint : copy.expandHint}
        data-testid="turn-tool-group-trigger"
        onClick={handleToggle}
      >
        <span className="acf-w57-toolgroup-lead">
          <DotMatrixPhaseIndicator phase={derivedPhase} isStatic={!isAnimated} />
          <span className="acf-w57-toolgroup-summary" data-testid="turn-tool-group-summary">
            {summaryText}
          </span>
        </span>
        <span className="acf-w57-toolgroup-tail">
          <span className="acf-w57-toolgroup-count" data-testid="turn-tool-group-count">
            {copy.callCount(calls.length)}
          </span>
          {previewTruncated || isExpanded ? (
            <span className="acf-w57-toolgroup-chevron" aria-hidden="true">
              <RightOutlined />
            </span>
          ) : null}
        </span>
      </button>

      {!isExpanded ? (
        <div
          className="acf-r16-toolgroup-preview"
          data-testid="turn-tool-group-preview"
          data-truncated={previewTruncated ? 'true' : 'false'}
          style={{ maxHeight: TOOL_PREVIEW_MAX_HEIGHT_PX }}
          tabIndex={previewTruncated ? 0 : undefined}
          aria-label={copy.regionLabel}
        >
          {previewRows.map((row) => (
            <div
              key={row.key}
              className={[
                'acf-r16-toolgroup-preview-row',
                row.kind === 'cluster' ? 'acf-r16-toolgroup-preview-row--cluster' : '',
                row.active ? 'acf-r16-toolgroup-preview-row--active' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              data-testid={`turn-tool-preview-row-${row.key}`}
              data-depth={row.depth}
              data-kind={row.kind}
              data-status={row.statusKind}
              data-active={row.active ? 'true' : 'false'}
              style={{ paddingLeft: 8 + Math.max(0, row.depth) * TOOL_PREVIEW_INDENT_PX }}
            >
              {row.kind === 'cluster' ? (
                <span className="acf-r16-toolgroup-preview-cluster">{row.label}</span>
              ) : (
                <>
                  <span
                    className={`acf-r16-toolgroup-preview-status acf-r16-toolgroup-preview-status--${row.statusKind ?? 'other'}`}
                  >
                    {copy.statusLabels[row.statusKind ?? 'other']}
                  </span>
                  <span className="acf-r16-toolgroup-preview-tool">{row.label}</span>
                  {row.argsPreview ? (
                    <span className="acf-r16-toolgroup-preview-args" title={row.argsPreview}>
                      {row.argsPreview}
                    </span>
                  ) : null}
                </>
              )}
            </div>
          ))}
        </div>
      ) : null}

      {isExpanded ? (
        <div
          id={panelId}
          className="acf-w57-toolgroup-body"
          data-testid="turn-tool-group-body"
        >
          {groups.map((group) => (
            <div
              key={group.id}
              className="acf-w57-toolgroup-cluster"
              data-testid={`turn-tool-cluster-${group.id}`}
              data-verb={group.verb}
            >
              <div className="acf-w57-toolgroup-cluster-head">
                <span
                  className={`acf-w57-verb-badge acf-w57-verb-badge--${group.verb.toLowerCase()}`}
                >
                  {copy.verbLabels[group.verb]} · {group.count}
                </span>
                {group.totalDurationMs !== null ? (
                  <span className="acf-w57-tool-duration">
                    {formatToolDuration(group.totalDurationMs)}
                  </span>
                ) : null}
              </div>

              {group.calls.map((call, idx) => {
                const statusKind = classifyStatusKind(call.status);
                const durationMs = resolveCallDurationMs(call);
                const rowKey = call.id ?? call.callId ?? `${group.id}-${call.toolName}-${idx}`;
                const interactive = Boolean(onSelectToolCall);
                const rowClassName = [
                  'acf-w57-tool-row',
                  interactive ? 'acf-w57-tool-row--interactive' : '',
                  statusKind === 'failed' ? 'acf-w57-tool-row--failed' : '',
                ]
                  .filter(Boolean)
                  .join(' ');

                const content = (
                  <>
                    <div className="acf-w57-tool-row-main">
                      <span className="acf-w57-tool-row-left">
                        <span className="acf-w57-tool-name">{call.toolName}</span>
                        {call.argsPreview ? (
                          <span className="acf-w57-tool-args-preview" title={call.argsPreview}>
                            {call.argsPreview}
                          </span>
                        ) : null}
                      </span>
                      <span className="acf-w57-tool-row-right">
                        {durationMs !== null ? (
                          <span className="acf-w57-tool-duration">
                            {formatToolDuration(durationMs)}
                          </span>
                        ) : null}
                        <span
                          className={`acf-w57-tool-status acf-w57-tool-status--${statusKind}`}
                          data-status={call.status}
                        >
                          {copy.statusLabels[statusKind]}
                        </span>
                      </span>
                    </div>
                    {call.errorSummary ? (
                      <div className="acf-w57-tool-error">{call.errorSummary}</div>
                    ) : null}
                  </>
                );

                if (interactive) {
                  return (
                    <button
                      key={rowKey}
                      type="button"
                      className={rowClassName}
                      data-testid={`turn-tool-row-${rowKey}`}
                      style={{ textAlign: 'left', width: '100%' }}
                      onClick={() => onSelectToolCall?.(call)}
                    >
                      {content}
                    </button>
                  );
                }

                return (
                  <div
                    key={rowKey}
                    className={rowClassName}
                    data-testid={`turn-tool-row-${rowKey}`}
                  >
                    {content}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
});

export default TurnToolGroupCard;
