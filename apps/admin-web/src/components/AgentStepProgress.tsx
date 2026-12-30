import { Typography } from 'antd';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AgentStep } from '../api/agent';
import {
  createTerminalSnapshotStore,
  isTerminalSnapshotStatus,
  REAL_TERMINAL_SNAPSHOT_CLOCK,
  type TerminalSnapshotClock,
  type TerminalSnapshotState,
} from '../lib/terminal-snapshot';
import { formatDateTime } from '../utils/timeFormat';

export interface AgentStepProgressProps {
  steps: AgentStep[];
  /** 可选：传入后终态短时保留快照 4 秒；省略时保持既有行为。 */
  status?: string;
  executionId?: string;
  clock?: TerminalSnapshotClock;
  retentionMs?: number;
}

/** Only render after a successful detail read. The backend's stall predicate
 * uses MAX(step.createdAt), not the last write to the session (updatedAt). */
export default function AgentStepProgress({
  steps, status, executionId, clock = REAL_TERMINAL_SNAPSHOT_CLOCK, retentionMs,
}: AgentStepProgressProps) {
  const { t } = useTranslation();
  let latest: AgentStep | undefined;
  let latestTime = -Infinity;
  for (const step of steps) {
    const time = Date.parse(step.createdAt);
    if (time > latestTime) { latest = step; latestTime = time; }
  }
  const label = latest
    ? `${t('agents.progress.latest', { seq: latest.seq })} ${formatDateTime(latest.createdAt)}`
    : steps.length ? t('agents.progress.noTime') : t('agents.progress.noSteps');
  const store = useMemo(
    () => createTerminalSnapshotStore({ retentionMs, now: clock.now }),
    [retentionMs, clock],
  );
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [state, setState] = useState<TerminalSnapshotState>({ snapshot: null, remainingMs: 0 });

  useEffect(() => {
    if (timerRef.current !== null) {
      clock.clearTimer(timerRef.current);
      timerRef.current = null;
    }
    if (status === undefined) {
      store.clear();
      setState({ snapshot: null, remainingMs: 0 });
      return;
    }
    const next = store.observe({
      executionId: executionId ?? 'default', status, label, atMs: clock.now(),
    });
    setState(next);
    if (next.snapshot && next.remainingMs > 0) {
      timerRef.current = clock.setTimer(() => {
        timerRef.current = null;
        setState(store.state());
      }, next.remainingMs);
    }
    return () => {
      if (timerRef.current !== null) {
        clock.clearTimer(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [status, executionId, label, clock, store]);

  if (status !== undefined) {
    if (state.snapshot) {
      return (
        <Typography.Paragraph
          data-testid="terminal-progress-snapshot"
          data-snapshot-visible="true"
          data-terminal-status={state.snapshot.status}
        >
          {state.snapshot.label}
        </Typography.Paragraph>
      );
    }
    if (isTerminalSnapshotStatus(status)) return null;
  }
  return <Typography.Paragraph>
    {latest ? <>
      <strong>{t('agents.progress.latest', { seq: latest.seq })}</strong>{' '}
      <time dateTime={latest.createdAt}>{formatDateTime(latest.createdAt)}</time>
    </> : label}
  </Typography.Paragraph>;
}