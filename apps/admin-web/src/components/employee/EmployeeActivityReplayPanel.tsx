// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1211 > 900、EmployeeActivityReplayPanel@L354 函数体 929 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  Segmented,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  AuditOutlined,
  BookOutlined,
  BugOutlined,
  ClockCircleOutlined,
  DownloadOutlined,
  FileMarkdownOutlined,
  HistoryOutlined,
  LinkOutlined,
  MessageOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  StepBackwardOutlined,
  StepForwardOutlined,
  ThunderboltOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  exportEmployeeActivityReplay,
  fetchEmployeeActivityReplay,
} from '../../api/employeeActivityReplay';
import LoadingState from '../LoadingState';
import StateError from '../StateError';
import { useReducedMotion } from '../feedback/useReducedMotion';
import { showApiError } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { useRaceGuard } from '../../utils/raceGuard';
import {
  formatDateTime,
  formatLatencyMs,
  formatRelativeTime,
  formatShortTime,
} from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  ACTIVITY_REPLAY_COPY,
  ACTIVITY_REPLAY_DEFAULT_LIMIT,
  ACTIVITY_REPLAY_EXPORT_LIMIT,
  ACTIVITY_REPLAY_LANES,
  ACTIVITY_REPLAY_SPEEDS,
  PLAYBACK_CADENCE_MS,
  buildClientFallbackExportDossier,
  computeWindowRange,
  extractFrameCrossLinks,
  extractFrameLatencyMs,
  findNextErrorIndex,
  isFailureFrame,
  matchesFrameFilters,
  mergeReplayFrames,
  redactStringForClientFallback,
  sliceFrameMetadata,
  sortFramesChronologically,
  type ActivityReplayCopy,
  type ActivityReplayExportDossier,
  type ActivityReplayExportFormat,
  type ActivityReplayFrame,
  type ActivityReplayFrameStatus,
  type ActivityReplayLane,
  type ActivityReplaySpeed,
  type ActivityReplayStatusFilter,
  type ActivityReplayTimeline,
  type ActivityReplayWindowPreset,
  type EmployeeActivityReplayPanelProps,
} from './employeeActivityReplayTypes';
import './employee-activity-replay.css';

const { Text } = Typography;

interface ExportReceipt {
  filename: string;
  contentSha256: string;
  frameCount: number;
  fallbackUsed: boolean;
}

function laneIcon(lane: ActivityReplayLane) {
  switch (lane) {
    case 'trigger':
      return <ThunderboltOutlined aria-hidden="true" />;
    case 'session':
      return <MessageOutlined aria-hidden="true" />;
    case 'tool':
      return <ToolOutlined aria-hidden="true" />;
    case 'approval':
      return <SafetyCertificateOutlined aria-hidden="true" />;
    case 'memory':
      return <BookOutlined aria-hidden="true" />;
    case 'audit':
      return <AuditOutlined aria-hidden="true" />;
  }
}

function laneTagColor(lane: ActivityReplayLane): string {
  switch (lane) {
    case 'trigger':
      return 'geekblue';
    case 'session':
      return 'blue';
    case 'tool':
      return 'green';
    case 'approval':
      return 'gold';
    case 'memory':
      return 'default';
    case 'audit':
      return 'red';
  }
}

function statusTagColor(status: ActivityReplayFrameStatus): string {
  switch (status) {
    case 'ok':
      return 'success';
    case 'warn':
      return 'warning';
    case 'error':
      return 'error';
    case 'blocked':
      return 'volcano';
  }
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as HTMLElement;
  const tagName = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') {
    return true;
  }
  if (el.isContentEditable) return true;
  const role = typeof el.getAttribute === 'function' ? el.getAttribute('role') : null;
  if (role === 'textbox' || role === 'combobox' || role === 'searchbox') {
    return true;
  }
  if (
    typeof el.closest === 'function' &&
    el.closest('input, textarea, select, [contenteditable="true"], .ant-select-selector')
  ) {
    return true;
  }
  return false;
}

function triggerBrowserDownload(
  filename: string,
  content: string,
  format: ActivityReplayExportFormat,
): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const mime =
    format === 'json'
      ? 'application/json;charset=utf-8'
      : 'text/markdown;charset=utf-8';
  const blob = new Blob([content], { type: mime });
  if (typeof URL.createObjectURL !== 'function') return;
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  }
}

function EventInspectorPane({
  frame,
  employeeId,
  copy,
}: {
  frame: ActivityReplayFrame | null;
  employeeId: string;
  copy: ActivityReplayCopy;
}) {
  const latencyMs = useMemo(
    () => (frame ? extractFrameLatencyMs(frame) : null),
    [frame],
  );
  const crossLinks = useMemo(
    () => (frame ? extractFrameCrossLinks(frame, employeeId, copy) : []),
    [frame, employeeId, copy],
  );
  const slices = useMemo(
    () => (frame ? sliceFrameMetadata(frame) : null),
    [frame],
  );

  return (
    <Card
      variant="outlined"
      className="acf-replay-inspector"
      data-testid="activity-replay-inspector"
      title={
        <Space size={8}>
          <span>{copy.inspectorHeading}</span>
          <Tag color="green" icon={<SafetyCertificateOutlined />}>
            {copy.scrubbedBadge}
          </Tag>
        </Space>
      }
    >
      {!frame ? (
        <Empty description={copy.inspectorEmpty} />
      ) : (
        <div className="acf-replay-inspector-body">
          <Space size={6} wrap>
            <Tag color={laneTagColor(frame.lane)} icon={laneIcon(frame.lane)}>
              {copy.laneLabels[frame.lane]}
            </Tag>
            <Tag color={statusTagColor(frame.status)}>
              {copy.statusLabels[frame.status]}
            </Tag>
            {latencyMs !== null && (
              <Tag icon={<ClockCircleOutlined />}>
                {`${copy.fieldLatency} ${formatLatencyMs(latencyMs)}`}
              </Tag>
            )}
          </Space>

          <Text strong style={{ fontSize: 'var(--acf-font-md)' }} data-testid="inspector-frame-title">
            {redactStringForClientFallback(frame.title)}
          </Text>

          <div>
            <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
              {`${formatDateTime(frame.occurredAt)} · ${formatRelativeTime(frame.occurredAt)}`}
            </Text>
          </div>

          {frame.summary && (
            <div className="acf-replay-code-section">
              <span className="acf-replay-code-title">{copy.fieldSummary}</span>
              <pre className="acf-replay-code-pre" data-testid="inspector-summary">
                {redactStringForClientFallback(frame.summary)}
              </pre>
            </div>
          )}

          <div className="acf-replay-inspector-kv">
            <div className="acf-replay-kv-item">
              <span className="acf-replay-kv-label">{copy.fieldEventId}</span>
              <span className="acf-replay-kv-value" data-testid="inspector-event-id">
                {frame.eventId}
              </span>
            </div>
            <div className="acf-replay-kv-item">
              <span className="acf-replay-kv-label">{copy.fieldEntityId}</span>
              <span className="acf-replay-kv-value">{frame.entityId}</span>
            </div>
            {frame.sessionId && (
              <div className="acf-replay-kv-item">
                <span className="acf-replay-kv-label">{copy.fieldSessionId}</span>
                <span className="acf-replay-kv-value" data-testid="inspector-session-id">
                  {frame.sessionId}
                </span>
              </div>
            )}
            {frame.correlationId && (
              <div className="acf-replay-kv-item">
                <span className="acf-replay-kv-label">{copy.fieldCorrelationId}</span>
                <span className="acf-replay-kv-value" data-testid="inspector-correlation-id">
                  {frame.correlationId}
                </span>
              </div>
            )}
          </div>

          {crossLinks.length > 0 && (
            <div className="acf-replay-code-section">
              <span className="acf-replay-code-title">{copy.fieldCrossLinks}</span>
              <div className="acf-replay-cross-links" data-testid="inspector-cross-links">
                {crossLinks.map((link) => (
                  <a
                    key={`${link.kind}:${link.value}`}
                    className="acf-replay-cross-link"
                    href={link.href ?? '#'}
                    data-testid={`cross-link-${link.kind}`}
                  >
                    <LinkOutlined aria-hidden="true" />
                    <span>{link.label}</span>
                    <span className="acf-replay-cross-link-id">
                      {link.value.length > 16
                        ? `${link.value.slice(0, 12)}…`
                        : link.value}
                    </span>
                  </a>
                ))}
              </div>
            </div>
          )}

          <div className="acf-replay-code-section">
            <div className="acf-replay-code-header">
              <span className="acf-replay-code-title">{copy.fieldInputPreview}</span>
            </div>
            <pre className="acf-replay-code-pre" data-testid="inspector-input-preview">
              {slices?.inputPreview
                ? JSON.stringify(slices.inputPreview, null, 2)
                : copy.noPreviewData}
            </pre>
          </div>

          <div className="acf-replay-code-section">
            <div className="acf-replay-code-header">
              <span className="acf-replay-code-title">{copy.fieldOutputPreview}</span>
            </div>
            <pre className="acf-replay-code-pre" data-testid="inspector-output-preview">
              {slices?.outputPreview
                ? JSON.stringify(slices.outputPreview, null, 2)
                : copy.noPreviewData}
            </pre>
          </div>

          {slices?.extraMetadata && (
            <div className="acf-replay-code-section">
              <span className="acf-replay-code-title">{copy.fieldExtraMeta}</span>
              <pre className="acf-replay-code-pre">
                {JSON.stringify(slices.extraMetadata, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

export function EmployeeActivityReplayPanel({
  employeeId,
  employeeName,
}: EmployeeActivityReplayPanelProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy: ActivityReplayCopy = isEn
    ? ACTIVITY_REPLAY_COPY.en
    : ACTIVITY_REPLAY_COPY.zh;

  const reducedMotion = useReducedMotion();
  const fetchRace = useRaceGuard();

  const [windowPreset, setWindowPreset] =
    useState<ActivityReplayWindowPreset>('14d');
  const [reloadTick, setReloadTick] = useState(0);

  const [timeline, setTimeline] = useState<ActivityReplayTimeline | null>(null);
  const [allFrames, setAllFrames] = useState<ActivityReplayFrame[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [activeLanes, setActiveLanes] = useState<Set<ActivityReplayLane>>(
    () => new Set(ACTIVITY_REPLAY_LANES),
  );
  const [statusFilter, setStatusFilter] =
    useState<ActivityReplayStatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [activeEventId, setActiveEventId] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState<ActivityReplaySpeed>(1);

  const [exportingFormat, setExportingFormat] =
    useState<ActivityReplayExportFormat | null>(null);
  const [lastReceipt, setLastReceipt] = useState<ExportReceipt | null>(null);

  const rowRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const olderAbortRef = useRef<AbortController | null>(null);
  const activeEventIdRef = useRef<string | null>(activeEventId);
  activeEventIdRef.current = activeEventId;

  const triggerReload = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);

  // Reset timeline/frames/selection/receipt when switching employeeId
  useEffect(() => {
    olderAbortRef.current?.abort();
    olderAbortRef.current = null;
    setLoadingOlder(false);
    setTimeline(null);
    setAllFrames([]);
    setActiveEventId(null);
    activeEventIdRef.current = null;
    setLastReceipt(null);
    setLoadError(null);
    setIsPlaying(false);
  }, [employeeId]);

  useEffect(() => {
    olderAbortRef.current?.abort();
    olderAbortRef.current = null;
    setLoadingOlder(false);
    if (!employeeId) {
      fetchRace.next();
      return undefined;
    }
    const seq = fetchRace.next();
    const controller = new AbortController();
    const range = computeWindowRange(windowPreset);

    setLoading(true);
    setLoadError(null);
    setIsPlaying(false);

    fetchEmployeeActivityReplay(
      employeeId,
      {
        from: range.from,
        to: range.to,
        limit: ACTIVITY_REPLAY_DEFAULT_LIMIT,
      },
      controller.signal,
    )
      .then((res) => {
        if (!fetchRace.isLatest(seq)) return;
        const chronological = sortFramesChronologically(res.frames);
        setTimeline(res);
        setAllFrames(chronological);
        setActiveEventId((prev) => {
          if (prev && chronological.some((f) => f.eventId === prev)) {
            return prev;
          }
          return chronological[0]?.eventId ?? null;
        });
      })
      .catch((err: unknown) => {
        if (!fetchRace.isLatest(seq) || controller.signal.aborted) return;
        setLoadError(err ?? new Error(copy.loadFail));
        showApiError(err, copy.loadFail);
      })
      .finally(() => {
        if (fetchRace.isLatest(seq)) setLoading(false);
      });

    return () => {
      controller.abort();
      olderAbortRef.current?.abort();
      olderAbortRef.current = null;
      fetchRace.next();
    };
  }, [employeeId, windowPreset, reloadTick, fetchRace, copy.loadFail]);

  const filteredFrames = useMemo(
    () =>
      allFrames.filter((frame) =>
        matchesFrameFilters(frame, activeLanes, statusFilter, searchQuery),
      ),
    [allFrames, activeLanes, statusFilter, searchQuery],
  );

  const activeIndex = useMemo(() => {
    if (filteredFrames.length === 0) return -1;
    if (!activeEventId) return 0;
    const idx = filteredFrames.findIndex((f) => f.eventId === activeEventId);
    return idx >= 0 ? idx : 0;
  }, [filteredFrames, activeEventId]);

  const activeFrame =
    activeIndex >= 0 && activeIndex < filteredFrames.length
      ? filteredFrames[activeIndex]
      : null;

  const errorCount = useMemo(
    () => filteredFrames.filter((f) => isFailureFrame(f)).length,
    [filteredFrames],
  );

  const liveLaneCounts = useMemo(() => {
    const counts: Record<ActivityReplayLane, number> = {
      trigger: 0,
      session: 0,
      tool: 0,
      approval: 0,
      memory: 0,
      audit: 0,
    };
    if (allFrames.length === 0 && timeline) {
      return timeline.laneCounts;
    }
    for (const frame of allFrames) {
      counts[frame.lane] += 1;
    }
    return counts;
  }, [allFrames, timeline]);

  const scrollFrameIntoView = useCallback(
    (eventId: string) => {
      const node = rowRefs.current.get(eventId);
      if (node && typeof node.scrollIntoView === 'function') {
        node.scrollIntoView({
          block: 'nearest',
          behavior: reducedMotion ? 'auto' : 'smooth',
        });
      }
    },
    [reducedMotion],
  );

  const selectFrameByIndex = useCallback(
    (
      nextIndex: number,
      opts?: { scroll?: boolean; stopPlayback?: boolean },
    ) => {
      if (filteredFrames.length === 0) return;
      const clamped = Math.max(0, Math.min(filteredFrames.length - 1, nextIndex));
      const target = filteredFrames[clamped];
      if (!target) return;
      if (opts?.stopPlayback) {
        setIsPlaying(false);
      }
      setActiveEventId(target.eventId);
      if (opts?.scroll) {
        scrollFrameIntoView(target.eventId);
      }
    },
    [filteredFrames, scrollFrameIntoView],
  );

  const handleTogglePlay = useCallback(() => {
    if (filteredFrames.length === 0) return;
    if (!isPlaying && activeIndex >= filteredFrames.length - 1) {
      const first = filteredFrames[0];
      if (first) {
        activeEventIdRef.current = first.eventId;
        setActiveEventId(first.eventId);
      }
    }
    setIsPlaying((prev) => !prev);
  }, [filteredFrames, activeIndex, isPlaying]);

  const handleJumpNextError = useCallback(() => {
    const targetIdx = findNextErrorIndex(filteredFrames, activeIndex);
    if (targetIdx < 0) {
      message.info(copy.noErrorsInRange);
      return;
    }
    selectFrameByIndex(targetIdx, { scroll: true, stopPlayback: true });
  }, [filteredFrames, activeIndex, copy.noErrorsInRange, selectFrameByIndex]);

  // Playback interval timer (side effects run outside React state updaters)
  useEffect(() => {
    if (!isPlaying) return undefined;
    if (filteredFrames.length <= 1) {
      setIsPlaying(false);
      return undefined;
    }

    const cadenceMs = PLAYBACK_CADENCE_MS[speed];
    const timer = window.setInterval(() => {
      const prevId = activeEventIdRef.current;
      const currentIdx = prevId
        ? filteredFrames.findIndex((f) => f.eventId === prevId)
        : 0;
      const safeIdx = currentIdx >= 0 ? currentIdx : 0;
      if (safeIdx >= filteredFrames.length - 1) {
        const lastId = filteredFrames[filteredFrames.length - 1]?.eventId ?? prevId;
        if (lastId !== prevId) {
          activeEventIdRef.current = lastId;
          setActiveEventId(lastId);
        }
        setIsPlaying(false);
        return;
      }
      const nextFrame = filteredFrames[safeIdx + 1];
      if (nextFrame) {
        activeEventIdRef.current = nextFrame.eventId;
        setActiveEventId(nextFrame.eventId);
        scrollFrameIntoView(nextFrame.eventId);
      }
    }, cadenceMs);

    return () => window.clearInterval(timer);
  }, [isPlaying, speed, filteredFrames, scrollFrameIntoView]);

  // Stop playback when filtered list becomes empty
  useEffect(() => {
    if (filteredFrames.length === 0 && isPlaying) {
      setIsPlaying(false);
    }
  }, [filteredFrames.length, isPlaying]);

  // Keyboard navigation: ArrowLeft / ArrowRight / Space / Shift+E (guarded against inputs)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableEventTarget(event.target)) return;
      if (filteredFrames.length === 0) return;

      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        selectFrameByIndex(activeIndex - 1, { scroll: true, stopPlayback: true });
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        selectFrameByIndex(activeIndex + 1, { scroll: true, stopPlayback: true });
        return;
      }
      if (event.key === ' ' || event.code === 'Space') {
        const target = event.target;
        if (
          target &&
          typeof target === 'object' &&
          typeof (target as HTMLElement).closest === 'function' &&
          (target as HTMLElement).closest(
            'button, a, [role="button"], [role="tab"], [role="radio"], [role="switch"], [role="checkbox"], summary',
          )
        ) {
          return;
        }
        event.preventDefault();
        handleTogglePlay();
        return;
      }
      if (event.shiftKey && event.key.toLowerCase() === 'e') {
        event.preventDefault();
        handleJumpNextError();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    filteredFrames.length,
    activeIndex,
    selectFrameByIndex,
    handleTogglePlay,
    handleJumpNextError,
  ]);

  const handleToggleLane = (lane: ActivityReplayLane) => {
    setActiveLanes((prev) => {
      const next = new Set(prev);
      if (next.has(lane)) {
        next.delete(lane);
      } else {
        next.add(lane);
      }
      return next;
    });
  };

  const handleResetFilters = () => {
    setActiveLanes(new Set(ACTIVITY_REPLAY_LANES));
    setStatusFilter('all');
    setSearchQuery('');
  };

  const handleLoadOlder = async () => {
    if (!timeline?.nextCursor || loadingOlder) return;
    const epoch = fetchRace.current();
    if (epoch <= 0) return;
    olderAbortRef.current?.abort();
    const controller = new AbortController();
    olderAbortRef.current = controller;

    setLoadingOlder(true);
    try {
      const older = await fetchEmployeeActivityReplay(
        employeeId,
        {
          from: timeline.from,
          to: timeline.to,
          limit: ACTIVITY_REPLAY_DEFAULT_LIMIT,
          cursor: timeline.nextCursor,
        },
        controller.signal,
      );
      if (controller.signal.aborted || !fetchRace.isLatest(epoch)) return;
      setAllFrames((prev) => mergeReplayFrames(prev, older.frames));
      setTimeline((prev) =>
        prev
          ? {
              ...prev,
              nextCursor: older.nextCursor,
              degradedLanes: Array.from(
                new Set([...prev.degradedLanes, ...older.degradedLanes]),
              ),
            }
          : older,
      );
    } catch (err: unknown) {
      if (controller.signal.aborted || !fetchRace.isLatest(epoch)) return;
      showApiError(err, copy.loadFail);
    } finally {
      if (olderAbortRef.current === controller) {
        olderAbortRef.current = null;
      }
      if (fetchRace.isLatest(epoch)) {
        setLoadingOlder(false);
      }
    }
  };

  const handleExport = async (format: ActivityReplayExportFormat) => {
    setExportingFormat(format);
    const selectedLaneList = ACTIVITY_REPLAY_LANES.filter((lane) =>
      activeLanes.has(lane),
    );
    const range = timeline
      ? { from: timeline.from, to: timeline.to }
      : computeWindowRange(windowPreset);

    try {
      const dossier: ActivityReplayExportDossier =
        await exportEmployeeActivityReplay(employeeId, {
          from: range.from,
          to: range.to,
          lanes:
            selectedLaneList.length > 0
              ? selectedLaneList
              : [...ACTIVITY_REPLAY_LANES],
          format,
          limit: ACTIVITY_REPLAY_EXPORT_LIMIT,
        });
      triggerBrowserDownload(dossier.filename, dossier.content, dossier.format);
      setLastReceipt({
        filename: dossier.filename,
        contentSha256: dossier.contentSha256,
        frameCount: dossier.frameCount,
        fallbackUsed: false,
      });
      message.success(copy.exportSuccess(dossier.filename, dossier.frameCount));
    } catch {
      const fallback = buildClientFallbackExportDossier({
        employeeId,
        employeeName: employeeName ?? timeline?.employeeName ?? null,
        from: range.from,
        to: range.to,
        format,
        frames: filteredFrames.length > 0 ? filteredFrames : allFrames,
      });
      triggerBrowserDownload(fallback.filename, fallback.content, fallback.format);
      setLastReceipt({
        filename: fallback.filename,
        contentSha256: fallback.contentSha256,
        frameCount: fallback.frameCount,
        fallbackUsed: true,
      });
      message.warning(copy.exportFallbackNotice(fallback.filename));
    } finally {
      setExportingFormat(null);
    }
  };

  const resolvedEmployeeName = employeeName ?? timeline?.employeeName ?? null;
  const visibleSwimlanes = useMemo(
    () => ACTIVITY_REPLAY_LANES.filter((lane) => activeLanes.has(lane)),
    [activeLanes],
  );
  const playheadPct =
    filteredFrames.length > 0 && activeIndex >= 0
      ? ((activeIndex + 0.5) / filteredFrames.length) * 100
      : 0;

  return (
    <div
      className="acf-replay-root"
      data-testid="employee-activity-replay-panel"
    >
      <Card variant="outlined">
        <div className="acf-replay-header-bar">
          <div className="acf-replay-title-block">
            <div className="acf-replay-title-row">
              <HistoryOutlined aria-hidden="true" />
              <h3 className="acf-replay-title">{copy.title}</h3>
              {resolvedEmployeeName && (
                <Tag color="blue">{resolvedEmployeeName}</Tag>
              )}
              <Tag>{copy.totalEventsMetric(filteredFrames.length, allFrames.length)}</Tag>
            </div>
            <p className="acf-replay-subtitle">{copy.subtitle}</p>
          </div>

          <div className="acf-replay-header-actions">
            <Segmented
              size="small"
              value={windowPreset}
              onChange={(val) =>
                setWindowPreset(val as ActivityReplayWindowPreset)
              }
              options={[
                { label: copy.window24h, value: '24h' },
                { label: copy.window7d, value: '7d' },
                { label: copy.window14d, value: '14d' },
                { label: copy.window30d, value: '30d' },
              ]}
            />
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={triggerReload}
            >
              {copy.refreshBtn}
            </Button>
            <Button
              size="small"
              icon={<DownloadOutlined />}
              loading={exportingFormat === 'json'}
              disabled={exportingFormat !== null}
              onClick={() => void handleExport('json')}
              data-testid="replay-export-json-btn"
            >
              {copy.exportJsonBtn}
            </Button>
            <Button
              size="small"
              icon={<FileMarkdownOutlined />}
              loading={exportingFormat === 'markdown'}
              disabled={exportingFormat !== null}
              onClick={() => void handleExport('markdown')}
              data-testid="replay-export-md-btn"
            >
              {copy.exportMdBtn}
            </Button>
          </div>
        </div>

        {lastReceipt && (
          <div className="acf-replay-receipt" data-testid="replay-export-receipt">
            <SafetyCertificateOutlined aria-hidden="true" />
            <span>{lastReceipt.filename}</span>
            <span className="acf-replay-receipt-hash">
              {`${copy.exportChecksumLabel}: ${lastReceipt.contentSha256.slice(0, 12)}`}
            </span>
          </div>
        )}

        <div className="acf-replay-filters">
          <div className="acf-replay-lane-chips" role="group" aria-label={copy.filterAllLanes}>
            {ACTIVITY_REPLAY_LANES.map((lane) => {
              const pressed = activeLanes.has(lane);
              return (
                <button
                  key={lane}
                  type="button"
                  className="acf-replay-lane-chip"
                  data-lane={lane}
                  data-testid={`lane-chip-${lane}`}
                  aria-pressed={pressed}
                  onClick={() => handleToggleLane(lane)}
                >
                  <span className="acf-replay-lane-dot" data-lane={lane} />
                  {laneIcon(lane)}
                  <span>{copy.laneLabels[lane]}</span>
                  <span className="acf-replay-lane-count">
                    {groupDigits(liveLaneCounts[lane])}
                  </span>
                </button>
              );
            })}
            {activeLanes.size < ACTIVITY_REPLAY_LANES.length && (
              <Button size="small" type="link" onClick={handleResetFilters}>
                {copy.filterAllLanes}
              </Button>
            )}
          </div>

          <div className="acf-replay-filter-controls">
            <Segmented
              size="small"
              value={statusFilter}
              onChange={(val) =>
                setStatusFilter(val as ActivityReplayStatusFilter)
              }
              options={[
                { label: copy.statusFilterAll, value: 'all' },
                { label: copy.statusFilterIssues, value: 'issues' },
                { label: copy.statusLabels.ok, value: 'ok' },
                { label: copy.statusLabels.warn, value: 'warn' },
                { label: copy.statusLabels.error, value: 'error' },
                { label: copy.statusLabels.blocked, value: 'blocked' },
              ]}
            />
            <div className="acf-replay-search-wrap">
              <Input
                size="small"
                allowClear
                prefix={<SearchOutlined aria-hidden="true" />}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={copy.searchPlaceholder}
                aria-label={copy.searchAriaLabel}
                data-testid="replay-search-input"
              />
            </div>
          </div>
        </div>
      </Card>

      {timeline && timeline.degradedLanes.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={copy.degradedTitle}
          description={copy.degradedDesc(
            timeline.degradedLanes
              .map((lane) => copy.laneLabels[lane])
              .join(', '),
          )}
          data-testid="replay-degraded-alert"
        />
      )}

      {loading && allFrames.length === 0 ? (
        <LoadingState />
      ) : loadError !== null ? (
        <StateError error={loadError} onRetry={triggerReload} />
      ) : allFrames.length === 0 ? (
        <Card variant="outlined">
          <Empty
            description={
              <Space orientation="vertical" size={4}>
                <Text strong>{copy.emptyTitle}</Text>
                <Text type="secondary">{copy.emptyDesc}</Text>
              </Space>
            }
          />
        </Card>
      ) : filteredFrames.length === 0 ? (
        <Card variant="outlined">
          <Empty
            description={
              <Space orientation="vertical" size={8}>
                <Text strong>{copy.emptyFilteredTitle}</Text>
                <Text type="secondary">{copy.emptyFilteredDesc}</Text>
                <Button size="small" onClick={handleResetFilters}>
                  {copy.resetFiltersBtn}
                </Button>
              </Space>
            }
          />
        </Card>
      ) : (
        <>
          <div
            className="acf-replay-transport-card"
            data-testid="replay-transport-bar"
          >
            <div className="acf-replay-transport-row">
              <div className="acf-replay-transport-controls">
                <Button
                  size="small"
                  type="primary"
                  icon={
                    isPlaying ? (
                      <PauseCircleOutlined />
                    ) : (
                      <PlayCircleOutlined />
                    )
                  }
                  onClick={handleTogglePlay}
                  data-testid="replay-play-toggle"
                >
                  {isPlaying ? copy.pauseBtn : copy.playBtn}
                </Button>
                <Tooltip title={copy.prevBtn}>
                  <Button
                    size="small"
                    icon={<StepBackwardOutlined />}
                    disabled={activeIndex <= 0}
                    aria-label={copy.prevBtn}
                    onClick={() =>
                      selectFrameByIndex(activeIndex - 1, {
                        scroll: true,
                        stopPlayback: true,
                      })
                    }
                    data-testid="replay-prev-btn"
                  />
                </Tooltip>
                <Tooltip title={copy.nextBtn}>
                  <Button
                    size="small"
                    icon={<StepForwardOutlined />}
                    disabled={activeIndex >= filteredFrames.length - 1}
                    aria-label={copy.nextBtn}
                    onClick={() =>
                      selectFrameByIndex(activeIndex + 1, {
                        scroll: true,
                        stopPlayback: true,
                      })
                    }
                    data-testid="replay-next-btn"
                  />
                </Tooltip>
                <Segmented
                  size="small"
                  value={speed}
                  onChange={(val) => setSpeed(val as ActivityReplaySpeed)}
                  aria-label={copy.speedLabel}
                  options={ACTIVITY_REPLAY_SPEEDS.map((s) => ({
                    label: `${s}x`,
                    value: s,
                  }))}
                />
                <Button
                  size="small"
                  danger={errorCount > 0}
                  icon={<BugOutlined />}
                  disabled={errorCount === 0}
                  onClick={handleJumpNextError}
                  data-testid="replay-jump-next-error-btn"
                >
                  {errorCount > 0
                    ? `${copy.jumpNextErrorBtn} (${errorCount})`
                    : copy.jumpNextErrorBtn}
                </Button>
              </div>

              <div className="acf-replay-transport-meta">
                <span
                  className="acf-replay-position-badge"
                  data-testid="replay-cursor-position"
                >
                  {copy.framePosition(activeIndex + 1, filteredFrames.length)}
                </span>
                {errorCount > 0 && (
                  <Tag color="error">{copy.issuesCountBadge(errorCount)}</Tag>
                )}
                <span className="acf-replay-shortcuts-hint">
                  {copy.shortcutsHint}
                </span>
              </div>
            </div>

            <div className="acf-replay-scrubber-wrap">
              <input
                type="range"
                className="acf-replay-range"
                min={0}
                max={Math.max(0, filteredFrames.length - 1)}
                step={1}
                value={Math.max(0, activeIndex)}
                aria-label={copy.scrubberAriaLabel}
                aria-valuetext={
                  activeFrame
                    ? `${activeIndex + 1}/${filteredFrames.length}: ${activeFrame.title}`
                    : ''
                }
                data-testid="replay-scrubber-slider"
                onChange={(e) => {
                  const next = Number(e.target.value);
                  if (Number.isFinite(next)) {
                    selectFrameByIndex(next, {
                      scroll: true,
                      stopPlayback: true,
                    });
                  }
                }}
              />

              <div
                className="acf-replay-tick-rail"
                role="tablist"
                aria-label={copy.swimlaneHeading}
                data-testid="replay-tick-rail"
              >
                {filteredFrames.map((frame, idx) => {
                  const isActive = idx === activeIndex;
                  return (
                    <Tooltip
                      key={frame.eventId}
                      title={`${formatShortTime(frame.occurredAt)} · ${copy.laneLabels[frame.lane]} · ${frame.title}`}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        aria-label={`${idx + 1}. ${copy.laneLabels[frame.lane]} - ${frame.title}`}
                        className="acf-replay-tick"
                        data-lane={frame.lane}
                        data-status={frame.status}
                        data-active={isActive ? 'true' : 'false'}
                        data-testid={`replay-tick-${idx}`}
                        onClick={() =>
                          selectFrameByIndex(idx, {
                            scroll: true,
                            stopPlayback: true,
                          })
                        }
                      />
                    </Tooltip>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="acf-replay-workspace">
            <div className="acf-replay-left-col">
              <Card
                variant="outlined"
                title={copy.swimlaneHeading}
                extra={
                  <Text type="secondary" style={{ fontSize: 'var(--acf-font-xs)' }}>
                    {copy.chronologicalHint}
                  </Text>
                }
              >
                <div
                  className="acf-replay-swimlanes"
                  data-testid="replay-swimlane-matrix"
                >
                  {visibleSwimlanes.map((lane) => {
                    const laneNodes = filteredFrames
                      .map((frame, idx) => ({ frame, idx }))
                      .filter((item) => item.frame.lane === lane);
                    return (
                      <div
                        key={lane}
                        className="acf-replay-swimlane-row"
                        data-testid={`swimlane-row-${lane}`}
                      >
                        <div className="acf-replay-swimlane-label">
                          <span
                            className="acf-replay-lane-dot"
                            data-lane={lane}
                          />
                          {laneIcon(lane)}
                          <span>{copy.laneLabels[lane]}</span>
                        </div>
                        <div className="acf-replay-swimlane-track">
                          <div
                            className="acf-replay-playhead-line"
                            style={{ left: `${playheadPct}%` }}
                            aria-hidden="true"
                          />
                          {laneNodes.map(({ frame, idx }) => {
                            const leftPct =
                              ((idx + 0.5) / filteredFrames.length) * 100;
                            const isActive = idx === activeIndex;
                            return (
                              <Tooltip
                                key={frame.eventId}
                                title={`${formatShortTime(frame.occurredAt)} · ${frame.title}`}
                              >
                                <button
                                  type="button"
                                  className="acf-replay-swimlane-node"
                                  style={{ left: `${leftPct}%` }}
                                  data-lane={frame.lane}
                                  data-status={frame.status}
                                  data-active={isActive ? 'true' : 'false'}
                                  data-testid={`swimlane-node-${frame.eventId}`}
                                  aria-label={`${copy.laneLabels[frame.lane]}: ${frame.title}`}
                                  onClick={() =>
                                    selectFrameByIndex(idx, {
                                      scroll: true,
                                      stopPlayback: true,
                                    })
                                  }
                                />
                              </Tooltip>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Card>

              <Card variant="outlined" title={copy.streamHeading}>
                <div
                  className="acf-replay-stream-list"
                  data-testid="replay-event-stream"
                >
                  {filteredFrames.map((frame, idx) => {
                    const isActive = idx === activeIndex;
                    const latencyMs = extractFrameLatencyMs(frame);
                    return (
                      <button
                        key={frame.eventId}
                        ref={(el) => {
                          if (el) rowRefs.current.set(frame.eventId, el);
                          else rowRefs.current.delete(frame.eventId);
                        }}
                        type="button"
                        className="acf-replay-event-row"
                        data-lane={frame.lane}
                        data-status={frame.status}
                        data-active={isActive ? 'true' : 'false'}
                        data-testid={`replay-row-${frame.eventId}`}
                        aria-current={isActive ? 'step' : undefined}
                        onClick={() =>
                          selectFrameByIndex(idx, {
                            scroll: false,
                            stopPlayback: true,
                          })
                        }
                      >
                        <div className="acf-replay-event-head">
                          <div className="acf-replay-event-badges">
                            <Tag
                              color={laneTagColor(frame.lane)}
                              icon={laneIcon(frame.lane)}
                              style={{ marginInlineEnd: 0 }}
                            >
                              {copy.laneLabels[frame.lane]}
                            </Tag>
                            <Tag
                              color={statusTagColor(frame.status)}
                              style={{ marginInlineEnd: 0 }}
                            >
                              {copy.statusLabels[frame.status]}
                            </Tag>
                            {latencyMs !== null && (
                              <Tag style={{ marginInlineEnd: 0 }}>
                                {formatLatencyMs(latencyMs)}
                              </Tag>
                            )}
                          </div>
                          <span className="acf-replay-event-time">
                            {formatShortTime(frame.occurredAt)}
                          </span>
                        </div>
                        <div className="acf-replay-event-title">
                          {redactStringForClientFallback(frame.title)}
                        </div>
                        {frame.summary && (
                          <div className="acf-replay-event-summary">
                            {redactStringForClientFallback(frame.summary)}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>

                {timeline?.nextCursor && (
                  <div className="acf-replay-load-more">
                    <Button
                      size="small"
                      loading={loadingOlder}
                      onClick={() => void handleLoadOlder()}
                      data-testid="replay-load-older-btn"
                    >
                      {loadingOlder ? copy.loadingOlderBtn : copy.loadOlderBtn}
                    </Button>
                  </div>
                )}
              </Card>
            </div>

            <EventInspectorPane
              frame={activeFrame}
              employeeId={employeeId}
              copy={copy}
            />
          </div>
        </>
      )}
    </div>
  );
}

export default EmployeeActivityReplayPanel;
