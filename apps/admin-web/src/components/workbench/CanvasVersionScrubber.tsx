/**
 * Interactive version history bar & scrubber designed to plug cleanly into
 * `ArtifactLiveCanvasDrawer`.
 *
 * Features:
 * - Prev / Next version navigation arrows with boundary disabling;
 * - Interactive `v1`..`vN` version pills (or compact select when > 8 versions)
 *   synchronized with a range scrubber;
 * - Version timestamp (`utils/timeFormat`), author / step badge, and
 *   Latest / Historical status indicator;
 * - "Diff vs Previous" toggle with `+N / -M` delta chips and an expandable
 *   compact line-by-line diff preview panel (self-contained bounded LCS diff
 *   so importing into `ArtifactLiveCanvasDrawer` never creates a cycle);
 * - "Restore This Version" action invoking `onRestore(versionId, version)`.
 */
import {
  memo,
  useCallback,
  useMemo,
  useState,
  type ChangeEvent,
} from 'react';
import { Button, Tooltip } from 'antd';
import {
  ClockCircleOutlined,
  DiffOutlined,
  HistoryOutlined,
  LeftOutlined,
  RightOutlined,
  RollbackOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { formatDateTime, formatShortTime } from '../../utils/timeFormat';
import './workbench-delight-wave55.css';

export interface CanvasVersionSnapshot {
  id: string;
  /** 1-based version number (defaults to index + 1 when omitted). */
  version?: number;
  /** Artifact content at this version snapshot. */
  content: string;
  /** Creation timestamp (formatted via `utils/timeFormat`). */
  createdAt?: string | number | Date | null;
  /** Author or digital employee name that produced this version. */
  author?: string | null;
  /** Optional step label or sequence number (e.g. `"Step #4"` or `4`). */
  stepLabel?: string | number | null;
  /** Optional short change description. */
  note?: string | null;
}

export interface VersionDiffLine {
  type: 'context' | 'add' | 'del';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface VersionDiffSummary {
  lines: VersionDiffLine[];
  added: number;
  removed: number;
  unchanged: number;
  identical: boolean;
}

export interface CanvasVersionScrubberProps {
  /** Chronological version list (`v1`..`vN`). */
  versions: readonly CanvasVersionSnapshot[];
  /** Controlled active version ID. */
  activeVersionId?: string;
  /** Uncontrolled initial version ID (defaults to latest version). */
  defaultActiveVersionId?: string;
  /** ID of the currently live/head version (defaults to last item in `versions`). */
  liveVersionId?: string;
  /** Invoked when operator selects or scrubs to a version. */
  onSelectVersion?: (version: CanvasVersionSnapshot) => void;
  /** Invoked when operator clicks "Restore This Version". */
  onRestore?: (versionId: string, version: CanvasVersionSnapshot) => void | Promise<void>;
  /** Controlled "Diff vs Previous" panel toggle. */
  diffOpen?: boolean;
  /** Initial uncontrolled diff toggle state. Defaults to `false`. */
  defaultDiffOpen?: boolean;
  /** Invoked when diff preview toggle changes. */
  onDiffToggle?: (open: boolean) => void;
  /** Allow restoring even when viewing the live/latest version. Defaults to `false`. */
  allowRestoreLatest?: boolean;
  /** Loading state on the Restore button. */
  restoring?: boolean;
  /** Max diff lines rendered inside the compact preview panel. Defaults to `120`. */
  maxDiffPreviewLines?: number;
  className?: string;
}

const MAX_INLINE_PILLS = 8;
const DIFF_DP_CELL_LIMIT = 120_000;

function splitVersionLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n?/g, '\n').split('\n');
}

/**
 * Self-contained bounded LCS line diff (zero circular import with
 * `ArtifactLiveCanvasDrawer`). Trims common prefix/suffix first, then runs
 * O(m*n) LCS within cell budget with linear fallback for very large files.
 */
// eslint-disable-next-line react-refresh/only-export-components -- pure diff helper exported for tests
export function computeVersionLineDiff(
  previousText: string,
  currentText: string,
): VersionDiffSummary {
  const prev = splitVersionLines(previousText);
  const next = splitVersionLines(currentText);

  if (previousText === currentText) {
    return {
      lines: next.map((text, idx) => ({
        type: 'context',
        oldLine: idx + 1,
        newLine: idx + 1,
        text,
      })),
      added: 0,
      removed: 0,
      unchanged: next.length,
      identical: true,
    };
  }

  const minLen = Math.min(prev.length, next.length);
  let prefix = 0;
  while (prefix < minLen && prev[prefix] === next[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    prev[prev.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midPrev = prev.slice(prefix, prev.length - suffix);
  const midNext = next.slice(prefix, next.length - suffix);

  const lines: VersionDiffLine[] = [];
  let added = 0;
  let removed = 0;
  let unchanged = 0;

  for (let i = 0; i < prefix; i += 1) {
    lines.push({ type: 'context', oldLine: i + 1, newLine: i + 1, text: prev[i] });
    unchanged += 1;
  }

  const m = midPrev.length;
  const n = midNext.length;

  if (m === 0) {
    for (let j = 0; j < n; j += 1) {
      lines.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: midNext[j] });
      added += 1;
    }
  } else if (n === 0) {
    for (let i = 0; i < m; i += 1) {
      lines.push({ type: 'del', oldLine: prefix + i + 1, newLine: null, text: midPrev[i] });
      removed += 1;
    }
  } else if (m * n <= DIFF_DP_CELL_LIMIT) {
    const cols = n + 1;
    const dp = new Uint32Array((m + 1) * cols);
    for (let i = m - 1; i >= 0; i -= 1) {
      const rowOffset = i * cols;
      const nextRowOffset = (i + 1) * cols;
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midPrev[i] === midNext[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midPrev[i] === midNext[j]) {
        lines.push({
          type: 'context',
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
          text: midPrev[i],
        });
        unchanged += 1;
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
        lines.push({ type: 'del', oldLine: prefix + i + 1, newLine: null, text: midPrev[i] });
        removed += 1;
        i += 1;
      } else {
        lines.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: midNext[j] });
        added += 1;
        j += 1;
      }
    }
    while (i < m) {
      lines.push({ type: 'del', oldLine: prefix + i + 1, newLine: null, text: midPrev[i] });
      removed += 1;
      i += 1;
    }
    while (j < n) {
      lines.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: midNext[j] });
      added += 1;
      j += 1;
    }
  } else {
    for (let i = 0; i < m; i += 1) {
      lines.push({ type: 'del', oldLine: prefix + i + 1, newLine: null, text: midPrev[i] });
      removed += 1;
    }
    for (let j = 0; j < n; j += 1) {
      lines.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: midNext[j] });
      added += 1;
    }
  }

  const prevTailStart = prev.length - suffix;
  const nextTailStart = next.length - suffix;
  for (let k = 0; k < suffix; k += 1) {
    lines.push({
      type: 'context',
      oldLine: prevTailStart + k + 1,
      newLine: nextTailStart + k + 1,
      text: prev[prevTailStart + k],
    });
    unchanged += 1;
  }

  return { lines, added, removed, unchanged, identical: added === 0 && removed === 0 };
}

interface ScrubberCopy {
  barAria: string;
  prevAria: string;
  nextAria: string;
  sliderAria: string;
  selectAria: string;
  latestBadge: string;
  historicalBadge: string;
  stepPrefix: (step: string | number) => string;
  diffToggleLabel: string;
  diffNoPrevTip: string;
  restoreBtn: string;
  restoreLatestTip: string;
  diffCompareHeading: (prevVer: number, currVer: number) => string;
  diffIdentical: string;
  diffChangesOnly: string;
  diffAllLines: string;
  diffTruncated: (shown: number, total: number) => string;
}

const EN_COPY: ScrubberCopy = {
  barAria: 'Artifact version history scrubber',
  prevAria: 'Previous version',
  nextAria: 'Next version',
  sliderAria: 'Scrub artifact version',
  selectAria: 'Select artifact version',
  latestBadge: 'Latest',
  historicalBadge: 'Historical',
  stepPrefix: (step) => (typeof step === 'number' ? `Step #${step}` : step),
  diffToggleLabel: 'Diff vs Previous',
  diffNoPrevTip: 'v1 has no previous version to compare',
  restoreBtn: 'Restore This Version',
  restoreLatestTip: 'Already viewing the current live version',
  diffCompareHeading: (prevVer, currVer) => `Comparing v${prevVer} -> v${currVer}`,
  diffIdentical: 'No line-level changes from the previous version.',
  diffChangesOnly: 'Changes only',
  diffAllLines: 'All lines',
  diffTruncated: (shown, total) => `Showing first ${shown} of ${total} lines`,
};

const ZH_COPY: ScrubberCopy = {
  barAria: '产物版本历史时间轴',
  prevAria: '上一版本',
  nextAria: '下一版本',
  sliderAria: '拖动切换产物版本',
  selectAria: '选择产物版本',
  latestBadge: '当前最新',
  historicalBadge: '历史快照',
  stepPrefix: (step) => (typeof step === 'number' ? `步骤 #${step}` : step),
  diffToggleLabel: '对比上一版',
  diffNoPrevTip: '首个版本暂无上一版本可对比',
  restoreBtn: '恢复此版本',
  restoreLatestTip: '当前已在最新生效版本',
  diffCompareHeading: (prevVer, currVer) => `变更对比 v${prevVer} -> v${currVer}`,
  diffIdentical: '与上一版本相比无行级内容差异。',
  diffChangesOnly: '仅看变更',
  diffAllLines: '完整行',
  diffTruncated: (shown, total) => `已展示前 ${shown} / 共 ${total} 行`,
};

export const CanvasVersionScrubber = memo(function CanvasVersionScrubber({
  versions,
  activeVersionId,
  defaultActiveVersionId,
  liveVersionId,
  onSelectVersion,
  onRestore,
  diffOpen,
  defaultDiffOpen = false,
  onDiffToggle,
  allowRestoreLatest = false,
  restoring = false,
  maxDiffPreviewLines = 120,
  className,
}: CanvasVersionScrubberProps) {
  const { i18n } = useTranslation();
  const isZh = i18n.language?.toLowerCase().startsWith('zh') ?? false;
  const copy = isZh ? ZH_COPY : EN_COPY;

  const latestId = versions.length > 0 ? versions[versions.length - 1].id : '';
  const effectiveLiveId = liveVersionId ?? latestId;

  const [uncontrolledVersionId, setUncontrolledVersionId] = useState<string>(
    defaultActiveVersionId ?? latestId,
  );
  const [uncontrolledDiffOpen, setUncontrolledDiffOpen] = useState<boolean>(defaultDiffOpen);
  const [changesOnly, setChangesOnly] = useState<boolean>(false);

  const resolvedActiveIndex = useMemo(() => {
    if (versions.length === 0) return -1;
    const targetId = activeVersionId ?? uncontrolledVersionId;
    const found = versions.findIndex((item) => item.id === targetId);
    return found >= 0 ? found : versions.length - 1;
  }, [activeVersionId, uncontrolledVersionId, versions]);

  const activeVersion = resolvedActiveIndex >= 0 ? versions[resolvedActiveIndex] : null;
  const previousVersion = resolvedActiveIndex > 0 ? versions[resolvedActiveIndex - 1] : null;
  const isDiffOpen = (diffOpen ?? uncontrolledDiffOpen) && previousVersion !== null;

  const selectByIndex = useCallback(
    (nextIndex: number) => {
      if (nextIndex < 0 || nextIndex >= versions.length) return;
      const target = versions[nextIndex];
      if (activeVersionId === undefined) {
        setUncontrolledVersionId(target.id);
      }
      onSelectVersion?.(target);
    },
    [activeVersionId, onSelectVersion, versions],
  );

  const handleToggleDiff = useCallback(() => {
    if (!previousVersion) return;
    const next = !(diffOpen ?? uncontrolledDiffOpen);
    if (diffOpen === undefined) {
      setUncontrolledDiffOpen(next);
    }
    onDiffToggle?.(next);
  }, [diffOpen, onDiffToggle, previousVersion, uncontrolledDiffOpen]);

  const handleRangeChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const idx = Number(event.target.value) - 1;
      if (Number.isInteger(idx)) {
        selectByIndex(idx);
      }
    },
    [selectByIndex],
  );

  const handleSelectChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      const idx = versions.findIndex((item) => item.id === event.target.value);
      if (idx >= 0) {
        selectByIndex(idx);
      }
    },
    [selectByIndex, versions],
  );

  const diffSummary = useMemo<VersionDiffSummary | null>(() => {
    if (!activeVersion || !previousVersion) return null;
    return computeVersionLineDiff(previousVersion.content, activeVersion.content);
  }, [activeVersion, previousVersion]);

  const displayedDiffLines = useMemo(() => {
    if (!diffSummary) return { rows: [] as VersionDiffLine[], truncated: false, total: 0 };
    const filtered = changesOnly
      ? diffSummary.lines.filter((line) => line.type !== 'context')
      : diffSummary.lines;
    const rows = filtered.slice(0, maxDiffPreviewLines);
    return {
      rows,
      truncated: filtered.length > rows.length,
      total: filtered.length,
    };
  }, [changesOnly, diffSummary, maxDiffPreviewLines]);

  if (!activeVersion) return null;

  const activeVerNum = activeVersion.version ?? resolvedActiveIndex + 1;
  const prevVerNum = previousVersion
    ? previousVersion.version ?? resolvedActiveIndex
    : null;
  const isLiveVersion = activeVersion.id === effectiveLiveId;
  const canPrev = resolvedActiveIndex > 0;
  const canNext = resolvedActiveIndex < versions.length - 1;
  const canRestore = Boolean(onRestore) && (allowRestoreLatest || !isLiveVersion);

  const shortTime = activeVersion.createdAt
    ? formatShortTime(activeVersion.createdAt)
    : null;
  const exactTime = activeVersion.createdAt
    ? formatDateTime(activeVersion.createdAt)
    : undefined;
  const formattedStep =
    activeVersion.stepLabel !== undefined && activeVersion.stepLabel !== null
      ? copy.stepPrefix(activeVersion.stepLabel)
      : null;

  return (
    <section
      className={`acf-w55-scrubber${className ? ` ${className}` : ''}`}
      aria-label={copy.barAria}
      data-testid="canvas-version-scrubber"
      data-active-version={activeVersion.id}
    >
      <div className="acf-w55-scrubber-bar">
        <div className="acf-w55-scrubber-nav">
          <Tooltip title={copy.prevAria}>
            <button
              type="button"
              className="acf-w55-scrubber-arrow"
              aria-label={copy.prevAria}
              disabled={!canPrev}
              data-testid="canvas-version-prev-btn"
              onClick={() => selectByIndex(resolvedActiveIndex - 1)}
            >
              <LeftOutlined aria-hidden="true" />
            </button>
          </Tooltip>

          {versions.length <= MAX_INLINE_PILLS ? (
            <div className="acf-w55-scrubber-pills" role="group" aria-label={copy.selectAria}>
              {versions.map((ver, index) => {
                const verNum = ver.version ?? index + 1;
                const active = index === resolvedActiveIndex;
                return (
                  <button
                    key={ver.id}
                    type="button"
                    aria-pressed={active}
                    data-testid={`canvas-version-pill-v${verNum}`}
                    className={`acf-w55-scrubber-pill${
                      active ? ' acf-w55-scrubber-pill--active' : ''
                    }`}
                    onClick={() => selectByIndex(index)}
                  >
                    v{verNum}
                  </button>
                );
              })}
            </div>
          ) : (
            <select
              className="acf-w55-scrubber-select"
              aria-label={copy.selectAria}
              data-testid="canvas-version-select"
              value={activeVersion.id}
              onChange={handleSelectChange}
            >
              {versions.map((ver, index) => {
                const verNum = ver.version ?? index + 1;
                return (
                  <option key={ver.id} value={ver.id}>
                    v{verNum}
                  </option>
                );
              })}
            </select>
          )}

          {versions.length > 1 ? (
            <input
              type="range"
              min={1}
              max={versions.length}
              step={1}
              value={resolvedActiveIndex + 1}
              aria-label={copy.sliderAria}
              aria-valuetext={`v${activeVerNum}`}
              data-testid="canvas-version-range"
              className="acf-w55-scrubber-range"
              onChange={handleRangeChange}
            />
          ) : null}

          <Tooltip title={copy.nextAria}>
            <button
              type="button"
              className="acf-w55-scrubber-arrow"
              aria-label={copy.nextAria}
              disabled={!canNext}
              data-testid="canvas-version-next-btn"
              onClick={() => selectByIndex(resolvedActiveIndex + 1)}
            >
              <RightOutlined aria-hidden="true" />
            </button>
          </Tooltip>
        </div>

        <div className="acf-w55-scrubber-meta">
          <span
            className={`acf-w55-scrubber-badge ${
              isLiveVersion
                ? 'acf-w55-scrubber-badge--latest'
                : 'acf-w55-scrubber-badge--historical'
            }`}
            data-testid="canvas-version-status-badge"
          >
            <HistoryOutlined aria-hidden="true" />
            <span>{isLiveVersion ? copy.latestBadge : copy.historicalBadge}</span>
          </span>

          {activeVersion.author || formattedStep ? (
            <span className="acf-w55-scrubber-author" data-testid="canvas-version-author">
              <UserOutlined aria-hidden="true" />
              <span>
                {[activeVersion.author, formattedStep].filter(Boolean).join(' · ')}
              </span>
            </span>
          ) : null}

          {shortTime ? (
            <span
              className="acf-w55-scrubber-time"
              title={exactTime}
              data-testid="canvas-version-timestamp"
            >
              <ClockCircleOutlined aria-hidden="true" />
              <span>{shortTime}</span>
            </span>
          ) : null}
        </div>

        <div className="acf-w55-scrubber-actions">
          <Tooltip title={previousVersion ? undefined : copy.diffNoPrevTip}>
            <button
              type="button"
              className={`acf-w55-scrubber-diff-btn${
                isDiffOpen ? ' acf-w55-scrubber-diff-btn--active' : ''
              }`}
              aria-pressed={isDiffOpen}
              disabled={!previousVersion}
              data-testid="canvas-version-diff-toggle"
              onClick={handleToggleDiff}
            >
              <DiffOutlined aria-hidden="true" />
              <span>{copy.diffToggleLabel}</span>
              {diffSummary && !diffSummary.identical ? (
                <>
                  <span className="acf-w55-scrubber-delta-add">+{diffSummary.added}</span>
                  <span className="acf-w55-scrubber-delta-del">-{diffSummary.removed}</span>
                </>
              ) : null}
            </button>
          </Tooltip>

          {onRestore ? (
            <Tooltip title={!canRestore ? copy.restoreLatestTip : undefined}>
              <Button
                size="small"
                type={canRestore ? 'primary' : 'default'}
                ghost={canRestore}
                disabled={!canRestore}
                loading={restoring}
                icon={<RollbackOutlined aria-hidden="true" />}
                data-testid="canvas-version-restore-btn"
                onClick={() => {
                  if (!canRestore) return;
                  void onRestore(activeVersion.id, activeVersion);
                }}
              >
                {copy.restoreBtn}
              </Button>
            </Tooltip>
          ) : null}
        </div>
      </div>

      {isDiffOpen && diffSummary && prevVerNum !== null ? (
        <div
          className="acf-w55-scrubber-diff-panel"
          data-testid="canvas-version-diff-panel"
        >
          <div className="acf-w55-scrubber-diff-head">
            <span>
              {copy.diffCompareHeading(prevVerNum, activeVerNum)}
              {' · '}
              <span className="acf-w55-scrubber-delta-add">+{diffSummary.added}</span>
              {' / '}
              <span className="acf-w55-scrubber-delta-del">-{diffSummary.removed}</span>
            </span>
            {!diffSummary.identical ? (
              <button
                type="button"
                className="acf-w55-scrubber-pill"
                aria-pressed={changesOnly}
                data-testid="canvas-version-diff-changes-only"
                onClick={() => setChangesOnly((prev) => !prev)}
              >
                {changesOnly ? copy.diffAllLines : copy.diffChangesOnly}
              </button>
            ) : null}
          </div>

          {diffSummary.identical ? (
            <div
              className="acf-w55-scrubber-diff-identical"
              data-testid="canvas-version-diff-identical"
            >
              {copy.diffIdentical}
            </div>
          ) : (
            <div className="acf-w55-scrubber-diff-scroll">
              <table className="acf-w55-scrubber-diff-table">
                <tbody>
                  {displayedDiffLines.rows.map((line, index) => {
                    const sign =
                      line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
                    return (
                      <tr
                        key={`${line.type}-${line.oldLine ?? 'x'}-${line.newLine ?? 'y'}-${index}`}
                        className={`acf-w55-scrubber-diff-row--${line.type}`}
                        data-diff-type={line.type}
                      >
                        <td className="acf-w55-scrubber-diff-gutter" aria-hidden="true">
                          {line.oldLine ?? ''}
                        </td>
                        <td className="acf-w55-scrubber-diff-gutter" aria-hidden="true">
                          {line.newLine ?? ''}
                        </td>
                        <td className="acf-w55-scrubber-diff-sign" aria-hidden="true">
                          {sign}
                        </td>
                        <td className="acf-w55-scrubber-diff-code">{line.text || ' '}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {displayedDiffLines.truncated ? (
                <div className="acf-w55-scrubber-diff-identical">
                  {copy.diffTruncated(displayedDiffLines.rows.length, displayedDiffLines.total)}
                </div>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
});

export default CanvasVersionScrubber;
